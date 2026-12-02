/**
 * KeePass standard icons (KDBX `IconID` 0–68, kdbxweb Consts.Icons) drawn with
 * Material Design Icons (PARITY B: the number is kept, the picture is ours —
 * KeePassXC's icon files are not copied). Custom icons are PNGs from the
 * vault, shown as data: URLs (frame CSP allows `img-src data:`).
 */
import { html, nothing, type TemplateResult } from 'lit';
import * as mdi from '@mdi/js';
import { icon } from './shared';

/** Index = KDBX icon id. */
export const STANDARD_ICONS: readonly string[] = [
  mdi.mdiKey, // 0 Key
  mdi.mdiEarth, // 1 World
  mdi.mdiAlert, // 2 Warning
  mdi.mdiServerNetwork, // 3 NetworkServer
  mdi.mdiFolderStar, // 4 MarkedDirectory
  mdi.mdiAccountMultiple, // 5 UserCommunication
  mdi.mdiPuzzle, // 6 Parts
  mdi.mdiNotebook, // 7 Notepad
  mdi.mdiWebBox, // 8 WorldSocket
  mdi.mdiCardAccountDetails, // 9 Identity
  mdi.mdiFileDocument, // 10 PaperReady
  mdi.mdiCamera, // 11 Digicam
  mdi.mdiRemote, // 12 IRCommunication
  mdi.mdiKeyChain, // 13 MultiKeys
  mdi.mdiFlash, // 14 Energy
  mdi.mdiScanner, // 15 Scanner
  mdi.mdiEarthPlus, // 16 WorldStar
  mdi.mdiDisc, // 17 CDRom
  mdi.mdiMonitor, // 18 Monitor
  mdi.mdiEmail, // 19 EMail
  mdi.mdiCog, // 20 Configuration
  mdi.mdiClipboardCheck, // 21 ClipboardReady
  mdi.mdiFilePlus, // 22 PaperNew
  mdi.mdiMonitorScreenshot, // 23 Screen
  mdi.mdiFlashAlert, // 24 EnergyCareful
  mdi.mdiMailbox, // 25 EMailBox
  mdi.mdiFloppy, // 26 Disk
  mdi.mdiHarddisk, // 27 Drive
  mdi.mdiFileQuestion, // 28 PaperQ
  mdi.mdiConsoleNetwork, // 29 TerminalEncrypted
  mdi.mdiConsole, // 30 Console
  mdi.mdiPrinter, // 31 Printer
  mdi.mdiApps, // 32 ProgramIcons
  mdi.mdiPlay, // 33 Run
  mdi.mdiCogs, // 34 Settings
  mdi.mdiMonitorShare, // 35 WorldComputer
  mdi.mdiArchive, // 36 Archive
  mdi.mdiBank, // 37 Homebanking
  mdi.mdiDesktopTower, // 38 DriveWindows
  mdi.mdiClock, // 39 Clock
  mdi.mdiEmailSearch, // 40 EMailSearch
  mdi.mdiFlag, // 41 PaperFlag
  mdi.mdiMemory, // 42 Memory
  mdi.mdiDelete, // 43 TrashBin
  mdi.mdiNote, // 44 Note
  mdi.mdiTimerOff, // 45 Expired
  mdi.mdiInformation, // 46 Info
  mdi.mdiPackageVariant, // 47 Package
  mdi.mdiFolder, // 48 Folder
  mdi.mdiFolderOpen, // 49 FolderOpen
  mdi.mdiFolderZip, // 50 FolderPackage
  mdi.mdiLockOpen, // 51 LockOpen
  mdi.mdiFileLock, // 52 PaperLocked
  mdi.mdiCheckCircle, // 53 Checked
  mdi.mdiPen, // 54 Pen
  mdi.mdiImage, // 55 Thumbnail
  mdi.mdiBookOpenVariant, // 56 Book
  mdi.mdiFormatListBulleted, // 57 List
  mdi.mdiAccountKey, // 58 UserKey
  mdi.mdiTools, // 59 Tool
  mdi.mdiHome, // 60 Home
  mdi.mdiStar, // 61 Star
  mdi.mdiPenguin, // 62 Tux
  mdi.mdiFeather, // 63 Feather
  mdi.mdiFoodApple, // 64 Apple
  mdi.mdiBookOpenPageVariant, // 65 Wiki
  mdi.mdiCash, // 66 Money
  mdi.mdiCertificate, // 67 Certificate
  mdi.mdiCellphone, // 68 BlackBerry
];

export function standardIcon(id: number): string {
  return STANDARD_ICONS[id] ?? mdi.mdiKey;
}

/** An entry or group icon: the custom PNG when present, else the standard one. */
export function itemIcon(
  iconId: number,
  customIconId: string | null,
  iconUrls: Record<string, string>,
): TemplateResult {
  const url = customIconId ? iconUrls[customIconId] : undefined;
  if (url) return html`<img class="custom-icon" src=${url} alt="" width="20" height="20" />`;
  return icon(standardIcon(iconId));
}

/** Picker grid of the 69 standard icons. */
export function iconGrid(
  selected: number | null,
  label: (id: number) => string,
  onPick: (id: number) => void,
): TemplateResult {
  return html`<div class="icon-grid" role="listbox">
    ${STANDARD_ICONS.map(
      (_path, id) =>
        html`<button
          type="button"
          class="icon-button icon-choice"
          role="option"
          aria-selected=${selected === id ? 'true' : 'false'}
          aria-label=${label(id)}
          title=${label(id)}
          @click=${() => onPick(id)}
        >
          ${icon(standardIcon(id))}
        </button>`,
    )}
  </div>`;
}

export const noIcon = nothing;
