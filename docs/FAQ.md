# 자주 묻는 질문

[README](../README.md) · [설치](INSTALL.md) · [보안](../SECURITY.md) · [개인정보](../PRIVACY.md)

English: see [the English section](#english) at the end.

### 마스터 비밀번호를 잊으면 어떻게 되나요?

되살릴 방법이 없습니다. 개발자도, Home Assistant 관리자도 열 수 없습니다. 금고를 만들 때
주는 **비상 키트**를 인쇄해 안전한 곳에 두세요. 키 파일을 쓰면 그 파일도 따로 백업하세요.

### Home Assistant 관리자나 Home Assistant에 침입한 사람이 비밀번호를 볼 수 있나요?

Home Assistant에는 암호문(KDBX 4)만 있습니다. 마스터 비밀번호, 파생 키, 평문은 서버로 가지
않으므로 파일을 빼 가도 마스터 비밀번호를 추측해야 합니다(Argon2id 64 MiB 기본값이 그 비용을
높입니다). 다만 Home Assistant 서버를 고칠 수 있는 사람은 패널의 코드를 바꿀 수 있습니다.
**확장프로그램은 Home Assistant가 보낸 코드를 실행하지 않으므로** 가장 안전한 경로입니다.
자세한 내용은 [SECURITY.md](../SECURITY.md).

### KeePassXC에서도 열 수 있나요?

네. 금고는 표준 KDBX 4 파일입니다. 패널의 도구 › **내보내기**(KDBX)나 금고 설정 › **백업**에서
받은 파일을 KeePassXC, KeePassDX, Strongbox가 그대로 엽니다. 다른 앱에서 만든 KDBX는 도구 ›
**가져오기**로 들여옵니다. 같은 파일을 여러 앱이 실시간으로 함께 고치는 동기화는 하지 않습니다.

### 크롬 웹 스토어에 있나요?

아직 없습니다. [릴리스](https://github.com/redchupa/ha-secure-keypass/releases)의 zip을 풀어
개발자 모드로 로드합니다([설치](INSTALL.md)). 릴리스 파일은 GitHub Actions가 태그된 코드에서
만들고 `SHA256SUMS.txt`를 함께 올립니다.

### 엣지, 파이어폭스, 사파리, 휴대폰에서는요?

확장프로그램은 크롬과 마이크로소프트 엣지에서 씁니다(같은 파일, [설치](INSTALL.md)). 파이어폭스와
사파리용은 아직 없습니다. 패널은 웹 페이지라 HTTPS로 연 Home Assistant라면 휴대폰
브라우저나 Home Assistant 앱에서도 쓸 수 있습니다. 휴대폰의 다른 앱에 자동으로 입력하려면 KDBX
파일을 KeePassDX(안드로이드)나 Strongbox(iOS)에서 여세요.

### Home Assistant가 꺼져 있거나 밖에서 연결이 안 되면요?

확장프로그램은 마지막으로 받은 암호문을 이 브라우저에 두므로 마스터 비밀번호로 열어 조회하고
입력할 수 있습니다. 그동안 고친 내용은 다시 연결되면 병합해 올립니다. 패널은 Home Assistant
화면이라 서버가 있어야 열립니다.

### 두 곳에서 동시에 고치면 어느 쪽이 남나요?

둘 다 남도록 병합합니다. 서로 다른 항목은 각각 반영되고, 같은 항목은 나중에 고친 쪽이
이깁니다(이전 값은 히스토리에 남음). 한쪽에서 지운 항목을 다른 쪽에서 고쳤다면 고친 사본을
버리지 않고 **Sync conflicts** 그룹에 모아 둡니다.

### 자동 입력이나 자동 제출이 안 돼요.

일부러 기본으로 꺼 두었습니다. 페이지를 열자마자 채우면 악성 페이지가 값을 빼 갈 위험이
커집니다. 확장 옵션에서 켤 수 있습니다. 로그인 칸의 아이콘과 계정 메뉴를 쓰려면 옵션 ›
**페이지 연동**에서 "모든 사이트" 권한을 허용하세요.

### 유출 확인(Have I Been Pwned)은 비밀번호를 보내나요?

아니요. 확인을 직접 시작했을 때만, 비밀번호마다 SHA-1 해시의 앞 5글자만 보냅니다. 서비스는
그 5글자로 시작하는 해시 목록을 돌려주고, 비교는 브라우저 안에서 합니다. 서비스는 여러분의 IP
주소와 Home Assistant 주소를 볼 수 있습니다.

### 통계 센서에는 무엇이 나오나요?

관리자가 옵션에서 켜고, 금고 소유자가 그 금고에서 공개를 켜야 생깁니다. 항목 수, 약한·재사용·
만료된 비밀번호 수, 다음 만료 시각 같은 **숫자만** 나옵니다. 센서 이름에 금고 이름이 들어가고
모든 Home Assistant 사용자가 볼 수 있으니 금고 이름을 정할 때 참고하세요.

### 패스키나 PIN으로 여는 건 안전한가요?

간편 잠금 해제는 잠금 해제 정보를 패스키(WebAuthn PRF)나 PIN에서 얻은 키로 봉해 둡니다.
Home Assistant에는 열 수 없는 묶음만 저장됩니다. 마스터 키를 바꾸면 모든 묶음이 무효가 되고,
세션 PIN은 브라우저를 닫거나 5번 틀리면 사라집니다. 경고를 읽고 필요할 때만 켜세요.

### 가족과 금고를 함께 쓸 수 있나요?

1.0에는 금고 공유가 없습니다. Home Assistant 사용자마다 자기 금고를 가지고, 관리자도 다른
사람의 금고를 열 수 없습니다.

### 왜 HTTPS가 필요한가요?

일반 HTTP에서는 같은 네트워크의 다른 기기가 페이지를 바꿔 마스터 비밀번호를 가로챌 수
있습니다. 그래서 패널은 HTTPS(또는 `localhost`)에서만 금고를 열고, 확장은 HTTP 주소에
경고를 띄웁니다.

### 확장프로그램 권한이 많아 보여요.

권한마다 쓰는 이유를 [PRIVACY.md](../PRIVACY.md)에 적어 두었습니다. "모든 사이트" 주소 권한은
페이지 연동을 켤 때만 요청합니다.

### 무료인가요?

네. 유료 기능, 광고, 개발자 서버가 없습니다. 도움이 되었다면 README의 후원 섹션으로 커피 한
잔을 보내 주세요.

### 번역이 어색해요.

한국어와 영어 외 8개 언어는 기계 번역에서 시작했습니다. [`locales/`](../locales/)나
[`translations/`](../custom_components/ha_secure_keypass/translations/)의 파일을 고쳐 풀
리퀘스트를 보내 주세요. CI가 키와 자리표시자를 검사합니다.

---

## English

**I forgot my master password.** Nobody can recover it: not the developer and
not a Home Assistant administrator. Print the emergency kit offered when you
create a vault, and back up your key file if you use one.

**Can a Home Assistant administrator, or an intruder, read my passwords?**
Home Assistant holds ciphertext only (KDBX 4); master passwords, derived keys
and plaintext never reach it, so a stolen file still needs the master password
guessed (Argon2id with 64 MiB by default makes that costly). Someone who can
change the Home Assistant server can change the panel's code, though. The
**extension never runs code sent by Home Assistant**, which makes it the
strongest path. See [SECURITY.md](../SECURITY.md).

**Does KeePassXC open my vault?** Yes. Files from Tools › **Export** (KDBX) or
Vault settings › **Backups** open in KeePassXC, KeePassDX and Strongbox. Bring
other KDBX files in with Tools › **Import**. Live two-way sync of one file
between several apps is not supported.

**Is the extension in the Chrome Web Store?** Not yet. Unzip it from the
[releases](https://github.com/redchupa/ha-secure-keypass/releases) and load it
in developer mode ([INSTALL](INSTALL.md)). Release files are built by GitHub
Actions from the tagged code, with `SHA256SUMS.txt`.

**Edge, Firefox, Safari, phones?** The extension works in Chrome and
Microsoft Edge (the same files, see [installing](INSTALL.md)); there is no
Firefox or Safari version yet. The panel is a web
page, so it works in a phone browser or the Home Assistant app when Home
Assistant is on HTTPS. To fill other apps on a phone, open the KDBX file in
KeePassDX (Android) or Strongbox (iOS).

**Home Assistant is down or unreachable.** The extension keeps the latest
ciphertext in this browser, so you can unlock, look up and fill; edits made
meanwhile are merged and uploaded when you are back. The panel needs the
server.

**Two places edited at once.** Both survive: different entries merge, the same
entry keeps the later edit (the earlier one stays in its history), and edits
to an entry deleted elsewhere are kept in a **Sync conflicts** group.

**Autofill or auto-submit doesn't happen.** It is off by default on purpose:
filling as soon as a page opens helps malicious pages. Turn it on in the
extension options. Field icons and the account menu need the "all sites"
permission under Options › **Page integration**.

**Does the breach check send my passwords?** No. Only when you start it, and
only the first five characters of each password's SHA-1 hash; the comparison
happens in your browser. The service sees your IP address and your Home
Assistant address.

**What do statistics sensors show?** Only numbers (entries, weak, reused and
expired passwords, next expiry), and only when an administrator enables them
and the vault owner publishes that vault. Sensor names include the vault name
and every Home Assistant user can see them.

**Are passkey and PIN unlock safe?** Quick unlock seals the unlock data with
a key from your passkey (WebAuthn PRF) or PIN; Home Assistant stores only a
bundle it can't open. Changing the master key invalidates every bundle; the
session PIN is gone when the browser closes or after five wrong tries.

**Can my family share a vault?** Not in 1.0. Each Home Assistant user has
their own vaults, and administrators can't open other people's.

**Why HTTPS?** Over plain HTTP another device on the network can change the
page and capture your master password. The panel opens vaults only over HTTPS
(or `localhost`); the extension warns on HTTP addresses.

**The extension asks for many permissions.** Each one is explained in
[PRIVACY.md](../PRIVACY.md). Access to all sites is requested only when you
turn on page integration.

**Is it free?** Yes: no paid features, ads or developer servers. If it helps
you, the README has a sponsor section.

**A translation reads oddly.** Besides Korean and English, the languages
started from machine translation. Fix the file in [`locales/`](../locales/) or
[`translations/`](../custom_components/ha_secure_keypass/translations/) and
open a pull request; CI checks keys and placeholders.
