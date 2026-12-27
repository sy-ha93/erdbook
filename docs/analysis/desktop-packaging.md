# 설치 프로그램(Windows, macOS)으로 나눠 주는 방법

**조사일**: 2026-12-27. 값과 정책은 이날 읽은 문서의 것이다. 가입하거나 결제하기 전에 다시 본다.

표기: **[실행]**은 이번에 돌려 본 것, **[어림]**은 확인하지 않은 판단이다. 링크가 없는 코드 이야기는 저장소의 코드를 읽은 것이다.

> **0단계를 했다(2026-12-27).** 실제 Windows에서 돌려 본 결과는 [데스크톱 시험판](../specs/desktop.md)에 있다. 아래는 그 전의 조사 그대로다. 5절의 권한 걱정은 풀렸다.

## 1. 권하는 것

**웹앱(PWA)을 먼저 공개하고, exe와 dmg는 같은 화면을 Electron으로 감싸 만든다. Tauri는 쓰지 않는다.**

- **PWA는 이미 있다.** HTTPS 주소에 올리면 Chrome과 Edge에서 설치하고, 제 창과 아이콘으로 열린다. 서명도 설치 파일도 필요 없다.
- **Electron에는 화면 코드가 거의 그대로 들어간다.** Chromium을 함께 싣기 때문이다. 지금 빌드를 고치지 않고 Electron 45에 넣었더니 예제 모델이 열리고 편집이 저장됐다 **[실행]**.
- **Tauri는 macOS에서 막힌다.** macOS의 WebKit을 쓰는데, WebKit은 사용자의 폴더를 직접 읽고 쓰는 기능에 [반대 입장](https://github.com/WebKit/standards-positions/issues/28)이다. 설치 파일은 작지만 파일 층을 새로 짜야 한다.
- **드는 돈**은 가장 적게 1년에 약 99달러다(Apple 가입비). Windows는 Microsoft Store로 내면 서명과 등록이 무료다.

`docs/planning.md` 3.7절의 "설치 파일(Electron)은 2단계에서 수요를 보고 얹는다. Tauri는 쓰지 않는다"와 같은 방향이다. 이번 조사로 그 결정을 바꿀 까닭은 나오지 않았다.

## 2. 비교

| | PWA | Electron | Tauri 2 | `erdbook serve`, 실행 파일 하나 |
| --- | --- | --- | --- | --- |
| 무엇인가 | 브라우저가 설치하는 웹앱 | Chromium과 Node를 함께 싣는 앱 | 운영체제의 웹뷰를 쓰는 Rust 앱 | 로컬 서버를 띄우고 브라우저를 여는 프로그램 |
| exe·dmg | 없음 | 있음 | 있음 | exe는 있음. 화면은 브라우저 |
| 화면 코드 고칠 것 | 없음 | 적음 | 많음(파일 층 전체) | 많음(파일 층과 서버) |
| Chrome·Edge 필요 | 예 | 아니오 | 아니오 | 파일을 서버가 다루면 어느 브라우저나 |
| 내려받는 크기 | 약 4 MB(압축 전) | 약 120~160 MB와 우리 파일 | 수 MB~십수 MB **[어림]** | 약 120 MB(Node를 실을 때) |
| 메모리 | 브라우저의 탭 하나 | 예제에서 약 450 MB **[실행]** | 재지 않음 | 서버와 브라우저 탭 |
| 자동 갱신 | 저절로(다음에 열 때) | 도구가 있음. macOS는 서명 필수 | 도구가 있음 | 직접 만들거나 npm |
| 서명 | 필요 없음 | 필요 | 필요 | exe로 나눠 주면 필요 |
| CLI·MCP 함께 싣기 | 못 함 | 됨(4.3절) | Node 프로그램을 따로 묶어 실음 | 가장 쉬움 |
| API 키 보관 | 브라우저(IndexedDB) | 운영체제의 보관함 | 운영체제의 보관함(따로 구현) | 브라우저나 파일 |
| 라이선스 | — | MIT. Chromium 고지 필요 | MIT·Apache-2.0 | Node 고지 필요 |
| 손이 가는 일 | 거의 없음 | 8주마다 새 주 버전 | Rust, 두 웹뷰의 차이 | 보안(로컬 서버), 갱신 |

크기의 근거:

- PWA는 지금 빌드의 크기다. 코드와 예제가 모두 들어 있다.
- Electron은 [45.8.2 배포 파일](https://github.com/electron/electron/releases/tag/v45.8.2)의 압축본이다: Windows x64 159 MB, macOS Apple 칩 121 MB. Linux판을 풀면 275 MB였다.
- Electron의 메모리는 네 프로세스의 합이다. 함께 쓰는 부분이 겹쳐 세어져 실제보다 크다. Linux에서 화면 없이 쟀다.
- Tauri는 [가장 작은 앱이 600 KB 아래](https://v2.tauri.app/start/)라고 한다. CLI와 MCP를 함께 실으면 Node만큼 커진다.

### 2.1 우리가 쓰는 브라우저 기능이 되는가

| 기능 | Electron 45 | Windows WebView2 | macOS WKWebView |
| --- | --- | --- | --- |
| 폴더 고르기(`showDirectoryPicker`) | 있음 **[실행]**. 창을 눌러 보지는 못했다 | 됨. [읽기·쓰기 권한 종류](https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2permissionkind)가 문서에 있다 | **안 됨.** [WebKit이 넣지 않기로 했다](https://bugs.webkit.org/show_bug.cgi?id=231706) |
| 변경 감지(`FileSystemObserver`) | 됨 **[실행]** | 문서를 찾지 못했다. 없으면 3초 훑기로 돈다 | 확인하지 못했다. 디스크 폴더의 핸들이 없어 쓸 데도 없다 |
| 브라우저 안 저장소(OPFS) | 됨 **[실행]** | 된다고 본다 **[어림]** | [됨](https://webkit.org/blog/12257/the-file-system-access-api-with-origin-private-file-system/) |
| 기억(IndexedDB) | 됨 **[실행]** | 된다고 본다 **[어림]** | 된다고 본다 **[어림]** |
| 서비스 워커 | 등록은 됐지만 돌지 않았다 **[실행]**. 파일이 앱 안에 있어 필요 없다 | 필요 없다 | 필요 없다 |
| Git 읽기(`isomorphic-git`) | 폴더 핸들로 읽으므로 폴더가 열리면 된다 | 왼쪽과 같다 | 폴더 핸들이 없어 새로 짜야 한다 |

WebView2의 차이는 [Edge와 WebView2의 차이 문서](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/browser-features)에서도 보았다. 파일 접근은 꺼진 기능 목록에 없다.

### 2.2 PWA로 되는 것과 안 되는 것

- **되는 것**: [주소창의 아이콘이나 메뉴로 설치](https://support.google.com/chrome/answer/9658361)한다. 작업 표시줄과 Dock에 놓을 수 있고, 한 번 연 뒤에는 오프라인에서도 열린다.
- **권한이 편해진다.** 설치한 앱은 폴더 권한을 한 번 받으면 [계속 기억한다](https://developer.chrome.com/blog/persistent-permissions-for-the-file-system-access-api).
- **파일 연결**은 [데스크톱의 Chrome·Edge 102부터](https://developer.chrome.com/docs/capabilities/web-apis/file-handling) 된다. 우리 모델은 파일이 아니라 폴더라 쓸모가 작다.
- **안 되는 것**: exe·dmg 배포, CLI와 MCP 함께 설치, Chrome·Edge가 없는 컴퓨터에서 편집.
- **로컬 AI 서버**: 인터넷 주소에서 연 화면이 `localhost`의 Ollama를 부르면 Chrome이 [142부터 권한을 묻는다](https://developer.chrome.com/blog/local-network-access). Ollama 쪽에도 우리 주소를 [`OLLAMA_ORIGINS`로 허용](https://docs.ollama.com/faq)해야 한다.

### 2.3 그 밖의 방법

- **Microsoft Store에 PWA 올리기(PWABuilder)**: [코드를 고치지 않고](https://learn.microsoft.com/en-us/microsoft-edge/progressive-web-apps/how-to/microsoft-store) 스토어에 낸다. 화면은 여전히 우리 주소에서 Edge로 열리고, 화면을 고쳐도 다시 심사받지 않는다. Windows에서 가장 싸게 "설치하는 프로그램"이 되는 길이다. macOS에는 없다.
- **Neutralinojs, Wails**: Tauri처럼 운영체제의 웹뷰를 쓴다고 알고 있다. 그러면 macOS에서 같은 문제가 있다. 깊이 보지 않았다.
- **Node의 실행 파일 만들기(SEA)**: 공식 문서에 아직 [활발히 개발 중](https://nodejs.org/api/single-executable-applications.html)(안정성 1.1)이라고 적혀 있다. Bun은 [Windows와 macOS용 실행 파일](https://bun.com/docs/compiler/executables)을 다른 운영체제에서도 만든다. Deno는 확인하지 못했다. CLI와 MCP를 Node 없이 나눠 줄 때 다시 본다.

## 3. 차례

| 단계 | 할 일 | 시작하는 때 | 크기 **[어림]** |
| --- | --- | --- | --- |
| 0 | Electron 시험판을 만들어 실제 Windows와 Mac에서 5절의 확인 목록을 본다. 공개하지 않는다 | 지금도 된다. 공개와 상관없다 | 브랜치 1개 |
| 1 | PWA를 정식 주소에 공개한다. CLI와 MCP는 npm에 올린다 | 사용자의 시험이 끝난 뒤 | 브랜치 1개 |
| 2 | Electron을 정식으로 만든다. Windows는 Microsoft Store, macOS는 서명한 dmg | 0단계가 통과하고, 설치 파일을 바라는 사람이 있을 때 | 브랜치 2~3개. 계정 심사는 따로 |
| 3 | 스토어 밖의 exe, winget, Homebrew, 자동 갱신 | 스토어를 쓰지 못하는 사람이 있을 때 | 브랜치 1~2개 |

사용자가 처음부터 exe와 dmg를 바라면 1과 2를 함께 해도 된다. 2는 1에 기대지 않는다.

**선택을 바꿀 신호**

- 0단계에서 Electron이 실제 폴더의 권한이나 감시를 제대로 다루지 못한다 → Electron 안에서 Node 어댑터를 쓴다(4.2절).
- 설치 크기나 메모리가 문제라는 말이 거듭 나온다 → 파일 층을 나눈 뒤 Tauri를 다시 본다.
- Chrome·Edge가 폴더 접근을 막거나 회사 정책으로 막힌 곳이 많다 → Electron을 앞당긴다. 그러면 `serve`는 필요 없을 수 있다.
- Windows 사용자만 있고 exe 파일 자체는 필요 없다 → PWABuilder로 충분하다. Electron을 미룬다.

## 4. 우리 코드에서 바뀌는 것

### 4.1 Electron

새 패키지 `packages/desktop` 하나가 생긴다. `core`, `cli`, `mcp`는 고치지 않는다.

| 자리 | 바뀌는 것 |
| --- | --- |
| `packages/desktop`(새로) | 창 만들기, `app://`로 `packages/web/dist` 내주기, 메뉴, 갱신, 바깥 링크를 브라우저로 열기, 파일 권한 처리 |
| `packages/web/src/pwa.ts` | 데스크톱에서는 서비스 워커를 등록하지 않는다 |
| `packages/web/src/chat/settings.ts` | API 키를 운영체제의 보관함에 둔다(4.4절). 처음에는 지금대로 두어도 된다 |
| `packages/web/src/export/picture.ts` | PDF는 숨은 프레임의 인쇄다. 인쇄 창이 뜨는지 확인한다 |
| `packages/web/src/fs/` | 0단계가 통과하면 그대로다 |
| `.github/workflows/` | Windows와 macOS에서 묶고 서명하는 작업. 공개 저장소의 [기본 실행기는 무료](https://docs.github.com/en/billing/concepts/product-billing/github-actions)다 |
| `packages/web/e2e/` | 데스크톱에서 열기·편집·저장을 보는 시험 몇 개 |

### 4.2 어댑터가 돕는 만큼과 모자란 만큼

모델을 읽고 쓰는 일은 `FileSystemAdapter` 하나로 모여 있고 Node 구현(`packages/core/src/node/fs.ts`)도 있다. 그러나 **어댑터만 바꿔 끼워서는 화면이 돌지 않는다.** 어댑터 밖에서도 브라우저의 폴더 핸들을 직접 받는다.

- `src/fs/`의 `open.ts`(고르기), `watch.ts`(감시), `permission.ts`, `probe.ts`(폴더가 있는지), `git.ts`(Git 읽기)
- `src/state/`의 `controller.ts`, `store.ts`, `memory.ts`(폴더 핸들을 IndexedDB에 기억)

Tauri와 `serve`는 이것을 모두 바꿔야 한다. 길은 둘이다.

1. 폴더 핸들처럼 생긴 객체를 만들어 뒤에서 네이티브 파일 기능을 부른다. 시험에서 쓰는 `src/fs/testing/fake-handle.ts`가 비슷한 꼴이다. 다만 기억하기(IndexedDB에 넣기)는 따로 짜야 한다.
2. "폴더"를 우리 인터페이스로 만들고 고르기·감시·기억·Git을 그 뒤로 옮긴다. 깔끔하지만 고칠 곳이 많다.

Electron도 0단계에서 막히면 이 일이 필요하다. 그때는 Node 어댑터를 그대로 쓸 수 있어 Tauri보다 적다.

### 4.3 CLI와 MCP

- **처음에는 함께 싣지 않고 npm으로 나눠 준다.** 쓰는 사람이 개발자이고 대부분 Node가 있다. 지금은 두 패키지가 `private`이라 올릴 준비가 먼저다.
- 나중에 싣는다면 Electron 안의 Node로 돌릴 수 있다. 그 스위치(`runAsNode`)는 [쓰지 않으면 끄라고 권한다](https://www.electronjs.org/docs/latest/tutorial/fuses). 악성 프로그램이 우리 앱을 Node 대신 쓸 수 있기 때문이다. 켤지는 그때 정한다.

### 4.4 API 키

지금은 저장을 켜면 IndexedDB에 글 그대로 남는다. Electron의 [`safeStorage`](https://www.electronjs.org/docs/latest/api/safe-storage)는 macOS 키체인과 Windows의 DPAPI로 암호화한다. Windows에서는 같은 사용자로 도는 다른 프로그램까지 막지는 못한다. macOS는 서명이 없으면 갱신할 때마다 권한을 물을 수 있다.

## 5. 이번에 돌려 본 것과 0단계의 확인 목록

Linux에서 Electron 45.8.2(Chromium 156)에 지금의 `packages/web/dist`를 고치지 않고 넣었다. 창은 띄우지 않았다.

- 예제 모델이 열렸다(엔터티 10개). 감시는 훑기가 아니라 `FileSystemObserver`로 돌았다.
- `window.__erd.execute`로 엔터티를 고치니 저장 상태가 `saved`가 됐다.
- 앱을 껐다 켜니 그 예제가 다시 열렸다.
- 여기까지는 모두 브라우저 안 저장소(OPFS)다. **실제 디스크의 폴더로는 해 보지 못했다.** 끌어놓기를 흉내 냈지만 이벤트가 가지 않았다.

0단계에서 실제 Windows와 Mac으로 볼 것:

1. "폴더 열기" 창이 뜨고, 첫 편집에서 쓰기 권한이 제대로 처리되는가
2. 다른 편집기에서 고친 것이 3초 안에 보이는가
3. 앱을 다시 켰을 때 폴더 권한이 남는가. Electron 45는 마지막 창이 닫히면 [권한을 지운다](https://releases.electronjs.org/pr/53690). 이어 가려면 `packages/desktop`이 권한을 기억했다가 답해야 한다. 그 길은 [이미 있다](https://github.com/electron/electron/issues/41957)
4. "변경 내역"의 Git 비교, 끌어놓기, PDF 인쇄, 엑셀 내려받기
5. AI 대화가 Claude API와 Ollama에 붙는가. 화면의 출처가 `app://erdbook`이 되어 서버가 거절할 수 있다

## 6. 배포와 서명

서명이 없어도 만들 수는 있지만, 받은 사람이 경고를 넘겨야 한다.

### 6.1 Windows

- **경고(SmartScreen)**: 서명이 없으면 "Windows의 PC 보호" 화면이 뜬다. 서명해도 처음에는 뜨고, 받은 사람이 쌓이면 사라진다. [수 주와 수백 번의 설치](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)가 걸릴 수 있다.
- **비싼 EV 인증서는 살 까닭이 없다.** 경고를 바로 없애 주던 혜택이 [2024년에 없어졌다](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options).
- **스마트 앱 컨트롤**이 켜진 Windows 11은 모르는 서명 없는 앱을 [아예 막는다](https://learn.microsoft.com/en-us/windows/apps/develop/smart-app-control/overview).

| 방법 | 값 | 한국에서 되는가 | 경고 |
| --- | --- | --- | --- |
| **Microsoft Store(MSIX)** | [가입](https://learn.microsoft.com/en-us/windows/apps/publish/partner-center/open-a-developer-account)도 [서명](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)도 무료 | 됨(전 세계) | 없음 |
| Azure Artifact Signing(옛 Trusted Signing) | [월 9.99달러부터](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) | **조직만.** [개인은 미국·캐나다만](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) | 처음에 있음 |
| OV 인증서 | [연 150~300달러](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options). 키는 USB 토큰이나 클라우드에 둔다 | 됨 | 처음에 있음 |
| Certum 오픈소스 인증서 | [29달러](https://certum.store/open-source-code-signing-code.html). 카드와 리더는 따로 | 개인용. 한국은 확인하지 못했다 | 처음에 있음 **[어림]** |
| SignPath Foundation | 무료 | [조건](https://signpath.org/terms.html): 이미 공개된 오픈소스, 어느 정도의 평판, 게시자 이름은 SignPath Foundation | 처음에 있음 **[어림]** |

- Artifact Signing의 한국 지원은 Microsoft 문서끼리 다르다. 제품 문서(2026-11-20)에는 한국 조직이 있고, Windows 앱 문서(2026-11-10)에는 없다. 제품 문서가 맞다고 보지만 가입 화면에서 확인한다. 신원 확인에는 1~30영업일이 걸린다고 한다.
- **설치 파일의 꼴**: 스토어에는 MSIX, 스토어 밖에는 NSIS로 만든 exe가 맞다. electron-builder의 자동 갱신이 [Windows에서는 NSIS](https://www.electron.build/docs/features/auto-update/)를 쓴다. MSI는 회사의 일괄 설치 요청이 있을 때 만든다. exe나 MSI를 스토어에 내면 [서명을 우리가 해야](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/app-package-requirements) 한다.
- **winget**: 공개 저장소에 설명 파일을 PR로 낸다. [조용한 설치가 되고 백신 검사를 통과해야](https://learn.microsoft.com/en-us/windows/package-manager/package/repository) 한다. 돈은 들지 않는다.

### 6.2 macOS

- **필요한 것**: Apple Developer Program([연 99달러](https://developer.apple.com/programs/whats-included/)), Developer ID 서명, [공증](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)(Apple이 악성 코드를 검사하는 절차). 비영리 단체·학교·정부는 가입비 면제를 청할 수 있고, 개인은 그 대상에 없다.
- **서명과 공증이 없으면** 받은 사람이 시스템 설정의 "개인정보 보호 및 보안"에서 ["그래도 열기"를 누르고 암호를 넣어야](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac) 한다. 자동 갱신도 [되지 않는다](https://www.electron.build/docs/features/auto-update/). 남에게 나눠 줄 것이면 가입하는 편이 낫다.
- **칩**: Apple 칩용만 먼저 낸다. 지금의 macOS 27은 [Intel Mac에서 돌지 않는다](https://macrumors.com/2026/06/10/macos-golden-gate-last-to-support-intel-apps/). Intel용은 요청이 있으면 더한다. 묶는 일만 늘고 코드는 같다.
- **꼴**: 나눠 주는 것은 dmg, 자동 갱신에는 zip도 함께 만든다. pkg는 시스템 폴더에 넣을 것이 없어 필요 없다.
- **Homebrew**: [Gatekeeper 검사를 통과해야](https://docs.brew.sh/Acceptable-Casks) 하므로 서명과 공증이 먼저다. 만든 사람이 직접 올리면 [별 225개, 포크 90개, 지켜보는 사람 90명 가운데 하나](https://docs.brew.sh/Package-Acceptance-Policy)가 있어야 한다. 그 전에는 우리 저장소(tap)로 낸다.
- **Mac App Store는 권하지 않는다.** 앱이 샌드박스에 갇혀 [접근할 수 있는 파일이 제한되고 Electron의 자동 갱신이 꺼진다](https://www.electronjs.org/docs/latest/tutorial/mac-app-store-submission-guide). 고른 폴더를 다음 실행에도 열려면 따로 처리해야 한다. 이와 달리 Windows 스토어의 Electron 앱은 보통 권한으로 돌아 폴더 접근이 같다고 본다 **[어림]**.

### 6.3 한 해에 드는 돈

| 구성 | 값 |
| --- | --- |
| PWA만 | 0달러(GitHub Pages). 도메인을 사면 그 값 |
| PWA + Windows 스토어 | 0달러 |
| **위에 macOS dmg를 더함(권함)** | **약 99달러** |
| 거기에 스토어 밖의 exe를 더함 | 조직이면 약 219달러, 한국의 개인이면 약 250~400달러(OV) |

## 7. 위험

| 위험 | 대응 |
| --- | --- |
| Electron이 실제 폴더에서 다르게 움직인다 | 0단계에서 먼저 본다. 막히면 Node 어댑터로 바꾼다 |
| **Electron을 계속 올려야 한다.** [8주마다 새 주 버전이 나오고 최근 셋만 지원한다](https://www.electronjs.org/docs/latest/tutorial/electron-timelines) | CI가 새 버전으로 시험하게 한다. 올릴 사람이 없으면 시작하지 않는다 |
| 화면의 허점이 컴퓨터 전체의 허점이 된다. AI의 답과 남의 모델 파일이 화면에 들어온다 | 화면에서 Node를 끄고 샌드박스를 켠다(기본값). 화면에 여는 기능을 최소로 한다 |
| 서명 키가 샌다 | CI의 비밀 값으로만 두고, 태그로 만든 릴리스에서만 쓴다 |
| 배포 길이 늘어 버전이 갈린다 | 같은 커밋에서 한꺼번에 만든다. 모델 파일 형식의 버전 검사가 이미 있다 |
| 라이선스 고지를 빠뜨린다 | Electron은 [MIT](https://github.com/electron/electron/blob/main/LICENSE)다. 배포 파일에 든 Chromium 고지(`LICENSES.chromium.html`)를 앱에 함께 넣는다. FFmpeg은 LGPL로 알고 있어 고치지 않고 쓴다. elkjs의 EPL-2.0 고지도 넣는다 |
| 웹 주소를 나중에 바꾸면 설치한 앱과 기억한 폴더가 이어지지 않는다 | 공개하기 전에 주소를 정한다 |

LGPL은 CLAUDE.md의 허용 목록에 이름이 없다. "수정 없이 의존성으로만 쓰는 약한 카피레프트"에 든다고 보지만 확인이 필요하다.

## 8. 정해야 할 것

### 8.1 CLAUDE.md의 "바꾸지 않는 결정"에 닿는 것

| 지금 결정 | 닿는 점 | 권하는 것 |
| --- | --- | --- |
| "브라우저에 설치하는 웹앱(PWA)이다" | Electron은 둘째 배포 방식이다 | "PWA가 기본이고, 같은 화면을 Electron으로도 낸다"로 고친다 |
| "편집은 Chrome과 Edge에서만 된다" | 데스크톱 앱에서도 된다 | 그렇게 덧붙인다 |
| "폴더 접근이 막히면 `npx erdbook serve`로 낸다" | Electron이 그 자리를 대신할 수 있다 | 그대로 둔다. 막혔을 때 다시 정한다 |
| 약한 카피레프트의 예외 | FFmpeg의 LGPL | LGPL을 예로 적는다 |

로그인·DB·서버가 없다는 것, 원본이 폴더의 파일이라는 것, 어댑터, 명령 API, Git 읽기 전용은 바뀌지 않는다.

### 8.2 사용자에게 묻는 것

1. **exe·dmg가 꼭 필요한가, "설치되고 아이콘이 있으면" 되는가?** 뒤라면 PWA로 충분하다.
2. **개인 이름으로 내는가, 조직으로 내는가?** 서명과 스토어에 이름이 보이고, 고를 수 있는 서명이 달라진다. 스토어의 개인 계정은 [사업과 상관없는 배포](https://learn.microsoft.com/en-us/windows/apps/publish/partner-center/open-a-developer-account)용이고, 나중에 회사 계정으로 바꿀 수 없다.
3. **연 99달러를 내고 macOS를 지원하는가?** 시험할 Mac이 있는가?
4. **Windows 사용자가 Microsoft Store를 쓸 수 있는가?** 회사에서 막아 두었다면 스토어 밖의 exe가 필요하다.
5. **웹 주소를 무엇으로 하는가?** `github.io`의 주소는 같은 계정의 다른 페이지와 브라우저 저장소를 함께 쓴다. API 키가 거기에 남을 수 있어 전용 도메인이 낫다.
6. **0단계(공개하지 않는 시험판)를 지금 하는가?** 공개를 미룬 결정과 부딪히지 않는다.

## 9. 확인하지 못한 것

- 실제 Windows와 Mac에서 도는 Electron 앱, 실제 디스크의 폴더, 권한이 다음 실행에 남는지
- WebView2의 `FileSystemObserver`, 그리고 WebView2와 WKWebView에서 우리 화면을 직접 돌린 결과
- 우리 앱을 묶은 설치 파일의 크기, Windows와 Mac의 메모리
- Azure 가격 페이지의 값(페이지에 숫자가 나오지 않아 다른 Microsoft 문서의 값을 적었다)
- Homebrew가 서명 없는 앱을 [2026년 9월에 막겠다던 계획](https://brew.sh/2026/06/11/homebrew-6.0.0/)을 그대로 했는지
- 한국에서 Certum과 SignPath를 쓸 수 있는지, Apple 가입비의 원화 값, FFmpeg 고지의 정확한 요건
