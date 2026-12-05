/**
 * Vault settings › Sharing (M9). The user's sharing key: set it up in one
 * of their own vaults, see its five-word fingerprint, stop sharing. A vault
 * that is not shared can be shared, and a new shared vault made. In a
 * shared vault the owner adds Home Assistant users who have a sharing key
 * (after comparing the fingerprint with them), removes them (the vault then
 * gets a new key they never had) and can give the vault a new key at any
 * time; a member sees the owner's fingerprint and can leave.
 *
 * Names come from Home Assistant and are rendered as text (I9).
 */
import { css, html, LitElement, nothing } from 'lit';
import {
  mdiAccountMultipleOutline,
  mdiAccountPlusOutline,
  mdiAccountRemoveOutline,
  mdiExitRun,
  mdiKeyPlus,
  mdiShareVariantOutline,
} from '@mdi/js';
import type { MemberInfo, MembersView, VaultMeta } from '@haskp/core/frame-protocol';
import type { FrameController, FrameState } from '../controller';
import { baseStyles, icon, onEnter, type T } from './shared';

interface Message {
  key: string;
  tone: 'error' | 'info';
  params?: Record<string, string | number>;
}

export class SharingPanel extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    message: { state: true },
    newLabel: { state: true },
    choice: { state: true },
    words: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare message: Message | null;
  declare newLabel: string;
  /** The person picked to add. */
  declare choice: string;
  /** Fingerprints worked out so far: `<user id> <public key>` → five words. */
  declare words: Map<string, string[]>;
  readonly #working = new Set<string>();

  constructor() {
    super();
    this.message = null;
    this.newLabel = '';
    this.choice = '';
    this.words = new Map();
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
      }
      section + section {
        border-top: 1px solid var(--divider);
        margin-top: 16px;
      }
      .fingerprint {
        font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
        overflow-wrap: anywhere;
        margin: 4px 0;
      }
      .people {
        list-style: none;
        margin: 8px 0;
        padding: 0;
        display: grid;
        gap: 8px;
      }
      .people li {
        display: flex;
        gap: 8px;
        align-items: flex-start;
      }
      .people .grow {
        flex: 1;
        min-width: 0;
      }
      .people .name {
        font-weight: 500;
      }
      .warning-box {
        border-inline-start: 4px solid var(--warning);
        padding: 8px 12px;
        margin: 8px 0 12px;
        background: color-mix(in srgb, var(--tint-warning) 10%, transparent);
        border-radius: 4px;
      }
      .info {
        color: var(--success);
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    void this.controller.loadSharing();
    const share = this.#meta()?.share;
    if (share) void this.controller.loadMembers();
    if (share?.role === 'owner') void this.controller.loadDirectory();
  }

  override updated(): void {
    // Fingerprints are worked out in the frame (WebCrypto), a few at a time.
    for (const [userId, publicKey] of this.#wantedFingerprints()) {
      const key = `${userId} ${publicKey}`;
      if (this.words.has(key) || this.#working.has(key)) continue;
      this.#working.add(key);
      void this.controller.fingerprintOf(userId, publicKey).then((words) => {
        this.#working.delete(key);
        this.words = new Map(this.words).set(key, words);
      });
    }
  }

  #meta(): VaultMeta | undefined {
    return this.state.vaults.find((vault) => vault.vault_id === this.state.selectedVaultId);
  }

  #wantedFingerprints(): [string, string][] {
    const wanted: [string, string][] = [];
    const view = this.state.members;
    if (view) {
      const ownerKey = this.#ownerKey(view);
      if (ownerKey) wanted.push([view.owner.user_id, ownerKey]);
      for (const person of view.members) {
        const key = this.#memberKey(person);
        if (key) wanted.push([person.user_id, key]);
      }
    }
    const chosen = this.state.directory?.find((user) => user.user_id === this.choice);
    if (chosen) wanted.push([chosen.user_id, chosen.public_key]);
    return wanted;
  }

  /**
   * The owner's key as this vault uses it (the key that sealed this user's
   * vault key), not the server's listing: see `FrameController.sealedKeyOf`.
   */
  #ownerKey(view: MembersView): string | undefined {
    return this.controller.sealedKeyOf(view.owner.user_id) ?? view.owner.identity?.public_key;
  }

  /**
   * A member's key as the vault pinned it. A member with a new sharing key
   * shows the new one: that is the key to compare before sealing to it again.
   */
  #memberKey(person: MemberInfo): string | undefined {
    if (person.identity && person.identity.key_id !== person.key_id)
      return person.identity.public_key;
    return this.controller.sealedKeyOf(person.user_id) ?? person.identity?.public_key;
  }

  #fingerprint(userId: string, publicKey: string | undefined) {
    const words = publicKey ? this.words.get(`${userId} ${publicKey}`) : undefined;
    if (!publicKey) return html`<p class="hint">${this.t('sharing.no_key')}</p>`;
    return html`<p class="fingerprint">${words ? words.join(' ') : '…'}</p>`;
  }

  get #busy(): boolean {
    return this.state.busy !== null;
  }

  /** Runs a step; on success shows `done` (or closes the dialog when the vault shown changes). */
  async #run(
    step: () => Promise<string | null>,
    done: string | null,
    closeAfter = false,
  ): Promise<void> {
    this.message = null;
    const error = await step();
    if (error) {
      this.message = { key: error, tone: 'error' };
      return;
    }
    if (closeAfter) {
      this.closest('dialog')?.close();
      return;
    }
    if (done) this.message = { key: done, tone: 'info' };
  }

  // ------------------------------------------------------------ the sharing key

  #keySection(meta: VaultMeta | undefined) {
    const { t } = this;
    const sharing = this.state.sharing;
    const heading = html`<h3>${t('sharing.key_title')}</h3>
      <p class="hint">${t('sharing.key_hint')}</p>`;
    if (sharing.supported === false) {
      return html`${heading}
        <p class="warning-box" id="sharing-unsupported">${t('sharing.unsupported')}</p>`;
    }
    if (!sharing.loaded) {
      return html`${heading}
        <p class="hint">${t('common.loading')}</p>`;
    }
    const identity = sharing.identity;
    const canHold = Boolean(meta && !meta.share && this.controller.ownsVault(meta.vault_id));
    if (!identity) {
      return html`${heading}
      ${
        canHold
          ? html`<div class="actions">
              <button
                type="button"
                class="primary"
                id="set-up-sharing"
                ?disabled=${this.#busy}
                @click=${() => void this.#run(() => this.controller.setUpSharing(), null)}
              >
                ${icon(mdiKeyPlus)} ${t('sharing.set_up_here')}
              </button>
            </div>`
          : html`<p class="hint">${t('sharing.set_up_elsewhere')}</p>`
      }`;
    }
    const holder = this.state.vaults.find((vault) => vault.vault_id === identity.vault_id);
    const isHolder = identity.vault_id === meta?.vault_id;
    return html`${heading}
      <p>${t('sharing.your_fingerprint')}</p>
      <p class="fingerprint" id="own-fingerprint">${sharing.fingerprint?.join(' ') ?? '…'}</p>
      <p class="hint">${t('sharing.kept_in', { label: holder?.label ?? '' })}</p>
      ${
        sharing.broken
          ? html`<p class="warning-box" id="sharing-broken">${t('sharing.key_broken')}</p>
              ${
                canHold
                  ? html`<div class="actions">
                      <button
                        type="button"
                        class="outlined"
                        id="set-up-again"
                        ?disabled=${this.#busy}
                        @click=${() => {
                          if (confirm(t('sharing.set_up_again_confirm'))) {
                            void this.#run(() => this.controller.setUpSharing(), null);
                          }
                        }}
                      >
                        ${icon(mdiKeyPlus)} ${t('sharing.set_up_again')}
                      </button>
                    </div>`
                  : nothing
              }`
          : !sharing.ready
            ? html`<p class="hint">${t('sharing.open_holder', { label: holder?.label ?? '' })}</p>`
            : nothing
      }
      ${
        isHolder
          ? html`${
                this.controller.hasSharedVaults
                  ? html`<p class="hint">${t('sharing.stop_has_shared')}</p>`
                  : nothing
              }
              <div class="actions">
                <button
                  type="button"
                  class="outlined danger"
                  id="stop-sharing"
                  ?disabled=${this.#busy || this.controller.hasSharedVaults}
                  @click=${() => {
                    if (confirm(t('sharing.stop_confirm'))) {
                      void this.#run(() => this.controller.stopSharing(), null);
                    }
                  }}
                >
                  ${t('sharing.stop')}
                </button>
              </div>`
          : nothing
      }`;
  }

  // ------------------------------------------------------------ this vault

  #shareSection(meta: VaultMeta) {
    const { t } = this;
    const ready = this.state.sharing.ready;
    const isHolder = this.state.sharing.identity?.vault_id === meta.vault_id;
    if (isHolder) {
      return html`<h3>${t('sharing.vault_title')}</h3>
        <p class="hint">${t('sharing.holder_not_shared')}</p>`;
    }
    if (!this.controller.ownsVault(meta.vault_id)) return nothing;
    return html`<h3>${t('sharing.vault_title')}</h3>
      <p class="hint">${t('sharing.share_hint')}</p>
      <p class="warning-box" role="note">${t('sharing.share_warning')}</p>
      <div class="actions">
        <button
          type="button"
          class="outlined"
          id="share-vault"
          ?disabled=${this.#busy || !ready}
          @click=${() => {
            if (confirm(t('sharing.share_confirm', { label: meta.label }))) {
              void this.#run(() => this.controller.shareVault(), 'sharing.converted');
            }
          }}
        >
          ${icon(mdiShareVariantOutline)} ${t('sharing.share_this')}
        </button>
      </div>`;
  }

  #newSharedSection() {
    const { t } = this;
    const ready = this.state.sharing.ready;
    const create = () =>
      void this.#run(() => this.controller.createSharedVault(this.newLabel), null, true);
    return html`<section id="new-shared">
      <h3>${t('sharing.new_title')}</h3>
      <p class="hint">${ready ? t('sharing.new_hint') : t('sharing.needs_key')}</p>
      <div class="row" @keydown=${onEnter(create)}>
        <input
          id="new-shared-label"
          maxlength="64"
          aria-label=${t('create.name_label')}
          placeholder=${t('create.name_label')}
          .value=${this.newLabel}
          ?disabled=${!ready}
          @input=${(e: Event) => (this.newLabel = (e.target as HTMLInputElement).value)}
        />
        <button
          type="button"
          class="primary"
          id="create-shared"
          ?disabled=${this.#busy || !ready || !this.newLabel.trim()}
          @click=${create}
        >
          ${icon(mdiAccountMultipleOutline)} ${t('sharing.create')}
        </button>
      </div>
    </section>`;
  }

  // ------------------------------------------------------------ people

  #status(person: MemberInfo) {
    const { t } = this;
    if (!person.key_id) return t('sharing.status_waiting');
    if (person.identity && person.identity.key_id !== person.key_id)
      return t('sharing.status_new_key');
    if (!person.identity) return t('sharing.status_no_key');
    return t('sharing.status_sealed');
  }

  #peopleList(view: MembersView, owner: boolean) {
    const { t } = this;
    const reseal = (person: MemberInfo) =>
      owner &&
      person.identity !== null &&
      person.identity.key_id !== person.key_id &&
      this.state.directory?.some((user) => user.user_id === person.user_id);
    return html`<ul class="people" id="people">
      <li data-user=${view.owner.user_id}>
        <span class="grow">
          <span class="name">${view.owner.name}</span>
          <span class="hint">${t('sharing.role_owner')}</span>
          ${this.#fingerprint(view.owner.user_id, this.#ownerKey(view))}
        </span>
      </li>
      ${view.members.map(
        (person) =>
          html`<li data-user=${person.user_id}>
            <span class="grow">
              <span class="name">${person.name}</span>
              <span class="hint">${this.#status(person)}</span>
              ${this.#fingerprint(person.user_id, this.#memberKey(person))}
            </span>
            ${
              reseal(person)
                ? html`<button
                    type="button"
                    class="outlined reseal"
                    ?disabled=${this.#busy}
                    @click=${() =>
                      void this.#run(
                        () => this.controller.addMember(person.user_id),
                        'sharing.resealed',
                      )}
                  >
                    ${t('sharing.reseal')}
                  </button>`
                : nothing
            }
            ${
              owner
                ? html`<button
                    type="button"
                    class="icon-button remove-member"
                    aria-label=${t('sharing.remove', { name: person.name })}
                    title=${t('sharing.remove', { name: person.name })}
                    ?disabled=${this.#busy}
                    @click=${() => {
                      if (confirm(t('sharing.remove_confirm', { name: person.name }))) {
                        void this.#run(() => this.controller.removeMember(person.user_id), null);
                      }
                    }}
                  >
                    ${icon(mdiAccountRemoveOutline)}
                  </button>`
                : nothing
            }
          </li>`,
      )}
    </ul>`;
  }

  #addPerson(view: MembersView) {
    const { t } = this;
    const taken = new Set([view.owner.user_id, ...view.members.map((m) => m.user_id)]);
    const people = (this.state.directory ?? []).filter((user) => !taken.has(user.user_id));
    const chosen = people.find((user) => user.user_id === this.choice);
    const full = view.members.length >= view.max_members;
    if (this.state.directoryError) {
      return html`<p class="error" role="alert">${t('sharing.directory_failed')}</p>`;
    }
    if (this.state.directory === null) return html`<p class="hint">${t('common.loading')}</p>`;
    if (full) return html`<p class="hint">${t('sharing.full', { count: view.max_members })}</p>`;
    if (people.length === 0) return html`<p class="hint" id="nobody">${t('sharing.nobody')}</p>`;
    return html`<label class="field">
        ${t('sharing.add_label')}
        <select
          id="add-person"
          @change=${(e: Event) => (this.choice = (e.target as HTMLSelectElement).value)}
        >
          <option value="" ?selected=${!chosen}>${t('sharing.choose_person')}</option>
          ${people.map(
            (user) =>
              html`<option value=${user.user_id} ?selected=${user.user_id === this.choice}>
                ${user.name}
              </option>`,
          )}
        </select>
      </label>
      ${
        chosen
          ? html`<p>${t('sharing.compare', { name: chosen.name })}</p>
              ${this.#fingerprint(chosen.user_id, chosen.public_key)}`
          : nothing
      }
      <div class="actions">
        <button
          type="button"
          class="primary"
          id="add-member"
          ?disabled=${this.#busy || !chosen}
          @click=${() => {
            if (!chosen) return;
            void this.#run(() => this.controller.addMember(chosen.user_id), null).then(() => {
              if (!this.message) this.choice = '';
            });
          }}
        >
          ${icon(mdiAccountPlusOutline)} ${t('sharing.add')}
        </button>
      </div>`;
  }

  #sharedSection(meta: VaultMeta) {
    const { t, state } = this;
    const share = meta.share!;
    const owner = share.role === 'owner';
    const view = state.members?.vault_id === meta.vault_id ? state.members : null;
    return html`<h3>${t('sharing.people_title')}</h3>
      <p class="hint">${owner ? t('sharing.owner_hint') : t('sharing.member_hint')}</p>
      ${
        state.membersError
          ? html`<p class="error" role="alert">${t(state.membersError)}</p>`
          : view
            ? this.#peopleList(view, owner)
            : html`<p class="hint">${t('common.loading')}</p>`
      }
      ${owner && view && state.sharing.ready ? this.#addPerson(view) : nothing}
      ${
        owner && !state.sharing.ready
          ? html`<p class="hint">${t('sharing.needs_key')}</p>`
          : nothing
      }
      ${
        owner
          ? html`<h3>${t('sharing.rotate_title')}</h3>
              <p class="hint">${t('sharing.rotate_hint')}</p>
              <div class="actions">
                <button
                  type="button"
                  class="outlined"
                  id="rotate-key"
                  ?disabled=${this.#busy || !state.sharing.ready}
                  @click=${() => void this.#run(() => this.controller.rotateKey(), null)}
                >
                  ${icon(mdiKeyPlus)} ${t('sharing.rotate')}
                </button>
              </div>`
          : html`<div class="actions">
              <button
                type="button"
                class="outlined danger"
                id="leave-vault"
                ?disabled=${this.#busy}
                @click=${() => {
                  if (confirm(t('sharing.leave_confirm', { label: meta.label }))) {
                    void this.#run(() => this.controller.leaveVault(), null, true);
                  }
                }}
              >
                ${icon(mdiExitRun)} ${t('sharing.leave')}
              </button>
            </div>`
      }`;
  }

  override render() {
    const { t } = this;
    const meta = this.#meta();
    return html`
      <section id="sharing-key">${this.#keySection(meta)}</section>
      ${
        meta
          ? html`<section id="sharing-vault">
              ${meta.share ? this.#sharedSection(meta) : this.#shareSection(meta)}
            </section>`
          : nothing
      }
      ${this.state.sharing.identity ? this.#newSharedSection() : nothing}
      ${
        this.message
          ? html`<p
              class=${this.message.tone === 'error' ? 'error' : 'info'}
              role="status"
              id="sharing-message"
            >
              ${t(this.message.key, this.message.params)}
            </p>`
          : nothing
      }
    `;
  }
}

customElements.define('haskp-sharing', SharingPanel);
