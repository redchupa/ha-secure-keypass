# HA Secure KeyPass

[한국어](https://github.com/redchupa/ha-secure-keypass/blob/main/README.md) | [English](https://github.com/redchupa/ha-secure-keypass/blob/main/README.en.md)

[![Release](https://img.shields.io/github/v/release/redchupa/ha-secure-keypass?label=release)](https://github.com/redchupa/ha-secure-keypass/releases)

**내 Home Assistant에 두는 비밀번호 관리자입니다.** 사이트마다 다른 아이디와 비밀번호를 한곳에 모아 두고, 로그인할 때 버튼 한 번으로 넣어 줍니다.

- 비밀번호를 회사 서버가 아니라 **내 Home Assistant**에 보관합니다
- 금고는 **내 브라우저 안에서만** 열립니다. Home Assistant도, 개발자도 내용을 볼 수 없습니다
- **무료**입니다. 광고도, 유료 기능도 없습니다
- 표준 KeePass 파일이라 KeePassXC 같은 다른 앱으로도 열 수 있습니다

![KeyPass 화면](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/panel-vault.png)

## 필요한 것

- Home Assistant **2026.10** 이상
- **`https://`** 로 여는 Home Assistant 주소([없다면 이렇게 준비합니다](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/GUIDE.md#https-준비하기))
- **크롬** 또는 **엣지** 브라우저(파이어폭스는 [설치 안내](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md#파이어폭스)를 보세요)

## 설치하기

1. 이 버튼을 눌러 **HA Secure KeyPass**를 설치하고 Home Assistant를 다시 시작합니다

   [![Home Assistant의 Marketplace(HACS)에서 이 저장소 열기](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=redchupa&repository=ha-secure-keypass&category=integration)

2. 이 버튼을 눌러 Home Assistant에 추가합니다. 입력할 것은 없습니다

   [![Home Assistant에 HA Secure KeyPass 추가](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=ha_secure_keypass)

3. 왼쪽 사이드바에 생긴 **KeyPass**를 열고 금고를 만듭니다. 마스터 비밀번호를 정하고, 마지막에 나오는 **비상 키트**를 인쇄해 두세요
4. 브라우저 확장 프로그램을 설치합니다: [크롬 웹 스토어](https://chromewebstore.google.com/detail/ha-secure-keypass/njnjddlbflinibkpmebiifnohkonlhgp) · [엣지 애드온](https://microsoftedge.microsoft.com/addons/detail/ha-secure-keypass/nfccjhjnankdimaooajhkgbbkdehddoj)
5. 설치하면 확장 설정 화면이 저절로 열립니다. Home Assistant 주소(예: `https://your_ha_url`)를 넣고 **주소 추가** › **접근 허용** › **Home Assistant로 로그인**을 차례로 누른 뒤 금고를 고릅니다

처음이라 막히면 [단계별 설치 안내](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/GUIDE.md#설치하고-시작하기)를 한 단계씩 따라 하세요.

## 쓰는 법

![브라우저 확장 화면](https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/extension-popup.png)

- **금고 열기**: 브라우저 툴바의 KeyPass 아이콘을 누르고 마스터 비밀번호를 넣습니다
- **로그인할 때**: 로그인 페이지에서 KeyPass 아이콘을 누르고, 계정 옆 **입력**을 누릅니다
- **새 계정 저장**: 사이트에 아이디와 비밀번호를 입력한 뒤 KeyPass 아이콘 › **계정 추가** › **현재 페이지에서 가져오기** › **저장**
- **크롬에 저장된 비밀번호 옮기기**: 크롬에서 비밀번호를 파일로 내보낸 뒤 KeyPass 화면 오른쪽 위 ⋮ › **가져오기**([자세히](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/GUIDE.md#4단계-계정-넣기))

Home Assistant 사이드바의 **KeyPass** 화면에서도 계정을 찾고, 보고, 고칠 수 있습니다. 휴대폰의 Home Assistant 앱에서도 됩니다.

## 꼭 기억하세요

- **마스터 비밀번호를 잊으면 아무도 금고를 열어 줄 수 없습니다.** 개발자도, Home Assistant 관리자도 마찬가지입니다. 비상 키트에 손으로 적어 안전한 곳에 두세요
- 외부 보안 감사는 아직 받지 않았습니다. 중요한 금고는 가끔 ⋮ › **내보내기**로 사본을 받아 USB 같은 다른 곳에도 두세요

## 더 알아보기

- [사용 안내](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/GUIDE.md): 지문·PIN으로 열기, 가족과 함께 쓰기, 백업과 복구, 휴대폰, 테마, 집이 비면 저절로 잠그기
- [자주 묻는 질문](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/FAQ.md)
- [설치·업데이트·삭제 자세히](https://github.com/redchupa/ha-secure-keypass/blob/main/docs/INSTALL.md): 파이어폭스, 직접 설치, 명령줄 도구
- [보안](https://github.com/redchupa/ha-secure-keypass/blob/main/SECURITY.md) · [개인정보 처리방침](https://github.com/redchupa/ha-secure-keypass/blob/main/PRIVACY.md)
- 문제가 생기면 [GitHub 이슈](https://github.com/redchupa/ha-secure-keypass/issues)로 알려 주세요

## ☕ 후원

유용하게 쓰고 계시다면 커피 한 잔으로 응원해 주세요 ☕
프로젝트를 꾸준히 유지하고 개선하는 데 큰 힘이 됩니다.

<table>
  <tr>
    <td align="center">
      <b>Toss (토스)</b><br/>
      <img src="https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/toss-donation.png" alt="Toss 후원 QR" width="200"/>
    </td>
    <td align="center">
      <b>PayPal</b><br/>
      <img src="https://raw.githubusercontent.com/redchupa/ha-secure-keypass/main/docs/images/paypal-donation.png" alt="PayPal 후원 QR" width="200"/>
    </td>
  </tr>
</table>

<p align="center">
  <a href="https://github.com/sponsors/redchupa"><img src="https://img.shields.io/badge/GitHub_Sponsors-❤️-pink?style=for-the-badge&logo=githubsponsors" alt="GitHub Sponsors"></a>
  <a href="https://www.paypal.com/redchupa"><img src="https://img.shields.io/badge/PayPal-후원-00457C?style=for-the-badge&logo=paypal&logoColor=white" alt="PayPal"></a>
</p>

도움이 되셨다면 저장소 오른쪽 위 ⭐ Star도 한 번 눌러 주세요.

## 라이선스

GPL-3.0-or-later. 사용한 외부 작업과 출처는 [NOTICE](https://github.com/redchupa/ha-secure-keypass/blob/main/NOTICE)에 있습니다.

<details>
<summary>English summary</summary>

HA Secure KeyPass is a free password manager that keeps your vault in your own
Home Assistant. The vault is a standard KeePass (KDBX 4) file that Home
Assistant stores only in encrypted form; it opens only in your browser, in the
Chrome or Edge extension or the KeyPass panel. It needs Home Assistant 2026.10
or later, reached over HTTPS. The English README is
[README.en.md](https://github.com/redchupa/ha-secure-keypass/blob/main/README.en.md).

</details>

<!-- ai-policy:start -->
## 🛡️ AI 사용 및 서버 보호 정책

재사용 조건은 [LICENSE](LICENSE)(GPL-3.0-or-later)뿐이고, 아래는 라이선스에 더하는 조건이 아니라 저작자의 부탁입니다.
이 코드를 AI 도구로 수집·학습·재작성할 때, 외부 서비스를 호출하는 부분의 요청 간격·대기·쿨다운 같은 **서버 보호 로직**은 일부만 가져가거나 재작성하더라도 그대로 두어 주시기를 부탁드립니다. 타사 서버에 부담을 주지 않기 위해서입니다.
AI 코딩 도구와 에이전트를 위한 자세한 안내는 [AGENTS.md](AGENTS.md)에 있습니다.
<!-- ai-policy:end -->
