"""Sensors (PLAN.md §4.5, M6).

The service device holds one diagnostic sensor: how many vaults Home
Assistant keeps. Statistics of a vault appear only when two people agree,
because every Home Assistant user can see entities and the vault label names
them: the administrator turns on statistics sensors in the integration
options, and the vault's owner turns on "Publish statistics to Home
Assistant" in the vault settings of the panel.

A published vault gets a device named after it with its revision, last
change, size and the counts the panel reports (entries, weak, reused and
expired passwords, next expiry) and, from M11, its security score. The panel
computes those after it opens the vault; the server cannot (invariant I1).
Sensors have no state attributes, and no value names an entry (invariant I6).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Final

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import EntityCategory, UnitOfInformation
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.typing import StateType
from homeassistant.util import dt as dt_util

from .const import (
    CONF_STATS_SENSORS,
    DEFAULT_STATS_SENSORS,
    DEVICE_MANUFACTURER,
    DEVICE_MODEL_SERVICE,
    DEVICE_MODEL_VAULT,
    DOMAIN,
    NAME,
    SIGNAL_VAULTS_CHANGED,
    STAT_SCORE,
)
from .index_store import VaultRecord
from .models import HaSecureKeyPassConfigEntry
from .vault_manager import VaultManager

# Push only: states change when the index does.
PARALLEL_UPDATES = 0

VAULT_DEVICE_PREFIX: Final = "vault_"


def service_device(entry: HaSecureKeyPassConfigEntry) -> DeviceInfo:
    """The integration's own device."""
    return DeviceInfo(
        identifiers={(DOMAIN, entry.entry_id)},
        name=NAME,
        manufacturer=DEVICE_MANUFACTURER,
        model=DEVICE_MODEL_SERVICE,
        sw_version=entry.runtime_data.integration_version,
        entry_type=DeviceEntryType.SERVICE,
    )


@callback
def async_register_service_device(
    hass: HomeAssistant, entry: HaSecureKeyPassConfigEntry
) -> dr.DeviceEntry:
    """Create (or find) the integration's own device before the vault devices.

    The vault devices name it by its registry id (``via_device_id``; the
    identifier-based ``via_device`` is deprecated and goes in Home Assistant
    2027.8), so it has to exist first.
    """
    return dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(DOMAIN, entry.entry_id)},
        name=NAME,
        manufacturer=DEVICE_MANUFACTURER,
        model=DEVICE_MODEL_SERVICE,
        sw_version=entry.runtime_data.integration_version,
        entry_type=DeviceEntryType.SERVICE,
    )


def vault_device(
    vault_id: str, label: str, service_device_id: str, sw_version: str
) -> DeviceInfo:
    """The device of one published vault, named after it."""
    return DeviceInfo(
        identifiers={(DOMAIN, f"{VAULT_DEVICE_PREFIX}{vault_id}")},
        name=label,
        manufacturer=DEVICE_MANUFACTURER,
        model=DEVICE_MODEL_VAULT,
        sw_version=sw_version,
        entry_type=DeviceEntryType.SERVICE,
        via_device_id=service_device_id,
    )


def vault_of_device(device: dr.DeviceEntry) -> str | None:
    """The vault a device stands for, or None for the service device."""
    for domain, identifier in device.identifiers:
        if domain == DOMAIN and identifier.startswith(VAULT_DEVICE_PREFIX):
            return identifier.removeprefix(VAULT_DEVICE_PREFIX)
    return None


def _stat(key: str) -> Callable[[VaultRecord], StateType | datetime]:
    """A reported count; unknown until the panel reported one."""

    def value(record: VaultRecord) -> StateType:
        return record.stats.get(key) if record.stats else None

    return value


def _time(text: str | None) -> datetime | None:
    return dt_util.parse_datetime(text) if text else None


@dataclass(frozen=True, kw_only=True)
class VaultSensorDescription(SensorEntityDescription):
    """A per-vault sensor and how to read it from the vault's record."""

    value_fn: Callable[[VaultRecord], StateType | datetime]


VAULT_SENSORS: Final[tuple[VaultSensorDescription, ...]] = (
    # M11: the header band's score (the panel computes it, 0 to 100).
    VaultSensorDescription(
        key=STAT_SCORE,
        translation_key=STAT_SCORE,
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=_stat(STAT_SCORE),
    ),
    VaultSensorDescription(
        key="entries",
        translation_key="entries",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=_stat("entries"),
    ),
    VaultSensorDescription(
        key="weak",
        translation_key="weak",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=_stat("weak"),
    ),
    VaultSensorDescription(
        key="reused",
        translation_key="reused",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=_stat("reused"),
    ),
    VaultSensorDescription(
        key="expired",
        translation_key="expired",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=_stat("expired"),
    ),
    VaultSensorDescription(
        key="next_expiry",
        translation_key="next_expiry",
        device_class=SensorDeviceClass.TIMESTAMP,
        value_fn=lambda record: _time((record.stats or {}).get("next_expiry")),
    ),
    VaultSensorDescription(
        key="last_modified",
        translation_key="last_modified",
        device_class=SensorDeviceClass.TIMESTAMP,
        value_fn=lambda record: _time(record.updated_at),
    ),
    VaultSensorDescription(
        key="revision",
        translation_key="revision",
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda record: record.revision,
    ),
    VaultSensorDescription(
        key="size",
        translation_key="size",
        device_class=SensorDeviceClass.DATA_SIZE,
        native_unit_of_measurement=UnitOfInformation.BYTES,
        suggested_unit_of_measurement=UnitOfInformation.KIBIBYTES,
        state_class=SensorStateClass.MEASUREMENT,
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda record: record.size,
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: HaSecureKeyPassConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the vault count and keep the published vaults' sensors in step."""
    manager = entry.runtime_data.manager
    service_device_id = async_register_service_device(hass, entry).id
    async_add_entities([VaultCountSensor(entry, manager)])
    enabled = bool(entry.options.get(CONF_STATS_SENSORS, DEFAULT_STATS_SENSORS))
    added: set[str] = set()

    @callback
    def reconcile() -> None:
        published = {
            vault_id: record
            for vault_id, record in manager.index.vaults.items()
            if enabled and record.publish_stats
        }
        registry = dr.async_get(hass)
        for device in dr.async_entries_for_config_entry(registry, entry.entry_id):
            vault_id = vault_of_device(device)
            if vault_id is None:
                continue
            record = published.get(vault_id)
            if record is None:
                # Unpublished, deleted, or sensors turned off: the device goes
                # and its entities with it.
                added.discard(vault_id)
                registry.async_remove_device(device.id)
            elif device.name != record.label:
                registry.async_update_device(device.id, name=record.label)
        new: list[VaultSensor] = []
        for vault_id, record in published.items():
            if vault_id not in added:
                added.add(vault_id)
                device = vault_device(
                    vault_id,
                    record.label,
                    service_device_id,
                    entry.runtime_data.integration_version,
                )
                new.extend(
                    VaultSensor(manager, vault_id, device, description)
                    for description in VAULT_SENSORS
                )
        if new:
            async_add_entities(new)

    reconcile()
    entry.async_on_unload(
        async_dispatcher_connect(hass, SIGNAL_VAULTS_CHANGED, reconcile)
    )


class _IndexSensor(SensorEntity):
    """A sensor that reads the vault index whenever it changes."""

    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, manager: VaultManager) -> None:
        """Read from the shared index."""
        self._manager = manager

    async def async_added_to_hass(self) -> None:
        """Write the state again after every change of the index."""
        self.async_on_remove(
            async_dispatcher_connect(
                self.hass, SIGNAL_VAULTS_CHANGED, self.async_write_ha_state
            )
        )


class VaultCountSensor(_IndexSensor):
    """How many vaults Home Assistant keeps, for every user together."""

    _attr_translation_key = "vault_count"
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_state_class = SensorStateClass.MEASUREMENT

    def __init__(
        self, entry: HaSecureKeyPassConfigEntry, manager: VaultManager
    ) -> None:
        """Belong to the service device."""
        super().__init__(manager)
        self._attr_unique_id = f"{entry.entry_id}_vault_count"
        self._attr_device_info = service_device(entry)

    @property
    def native_value(self) -> int:
        """The number of vaults."""
        return len(self._manager.index.vaults)


class VaultSensor(_IndexSensor):
    """One statistic of a published vault."""

    entity_description: VaultSensorDescription

    def __init__(
        self,
        manager: VaultManager,
        vault_id: str,
        device: DeviceInfo,
        description: VaultSensorDescription,
    ) -> None:
        """Belong to the vault's device."""
        super().__init__(manager)
        self.entity_description = description
        self._vault_id = vault_id
        self._attr_unique_id = f"{vault_id}_{description.key}"
        self._attr_device_info = device

    def _record(self) -> VaultRecord | None:
        record = self._manager.index.vaults.get(self._vault_id)
        return record if record is not None and record.publish_stats else None

    @property
    def available(self) -> bool:
        """Unavailable for the moment between unpublishing and removal."""
        return self._record() is not None

    @property
    def native_value(self) -> StateType | datetime:
        """The statistic from the vault's record."""
        if (record := self._record()) is None:
            return None
        return self.entity_description.value_fn(record)
