# Context Shelf

> [!NOTE]
> **이 저장소는 보관 상태입니다.** Chrome 확장은 **[Webside](https://github.com/ThreeLightStudio/webside)** 로 이어집니다. 서버와 계정 없이 모든 메모를 브라우저에만 두는 메모 확장입니다. 그 저장소는 준비 중이며, 준비되면 공개됩니다.
>
> 여기에는 이전 설계의 기록이 남습니다. 선택 동기화가 있던 확장, Context Server, MCP 어댑터, Raycast 클라이언트, 그리고 거기에 이르기까지의 이력입니다. 이 저장소의 코드는 더 관리하지 않습니다.

브라우저에서 보고 있는 글·영상에 붙여서 적는 Chrome 확장입니다.

- 단위는 **본 것(URL 하나)** 입니다. 프로젝트·세션·분류를 고르는 단계가 없습니다.
- 메모는 그 페이지 아래에 시간순으로 쌓입니다. 한 줄만 적든, 보면서 계속
  적든 같은 입력창에서 같은 동작입니다.
- 메모는 **항상 이 기기에 먼저** 저장됩니다. 서버 연결은 선택이며, 연결돼
  있으면 뒤에서 동기화합니다.

## 쓰는 법

1. 툴바 아이콘을 클릭하거나 단축키(macOS `⌃⇧L` = Control+Shift+L,
   Windows/Linux `Ctrl+Shift+L`)로 사이드 패널을 엽니다. 같은 단축키로
   닫습니다. 다른 확장과 겹치면 `chrome://extensions/shortcuts`에서 바꿉니다.
2. 적고 `⌘↵`(또는 `Ctrl+↵`)로 저장합니다. 입력창은 그대로 남아 이어서 적을
   수 있습니다.
3. 저장할 때 자동으로 붙는 것:
   - 페이지 URL과 제목
   - 페이지에서 **선택해 둔 문장** (최대 8,000자)
   - 페이지에 영상이 있으면 **재생 시점(초)**. 재생 중인 영상이 우선이고,
     메모하려고 멈춘 영상도 포함합니다. YouTube 광고 재생 중에는 붙이지 않습니다.
4. 입력창 아래에 **이 페이지에 남긴 메모**가 최신순으로 보입니다. 아직 서버로
   보내지 못한 메모도 "전송 대기" 표시와 함께 나옵니다.
5. 탭을 바꾸면 패널이 따라가고, 메모가 있는 페이지에서는 툴바 아이콘 배지에
   개수가 표시됩니다.
6. 돋보기 아이콘의 **전체 메모**에서 검색·기간별 복사를 할 수 있습니다. 메모를
   클릭하면 그 페이지가 열리고, 재생 시점이 있는 YouTube 메모는 그 시점부터
   열립니다.

### 같은 페이지로 보는 기준

주소가 조금 달라도 같은 것을 보고 있으면 같은 페이지로 묶습니다
([`src/normalizeUrl.ts`](src/normalizeUrl.ts)).

- YouTube 영상은 영상 ID 기준입니다. `watch?v=…&t=754s`, `youtu.be/…`,
  `/shorts/…`, `/embed/…`, `si`·`list`·`feature` 파라미터가 모두 같은 영상입니다.
- `utm_*`, `fbclid`, `gclid` 같은 추적 파라미터는 무시합니다.
- 해시(`#section`)는 무시합니다. 단, 해시 라우팅(`#/…`, `#!…`)은 유지합니다.
- `www.`, 끝의 `/`는 무시합니다.

주소의 타임스탬프나 추적 파라미터만 바뀌면 작성 중인 메모는 유지되고, 다른
페이지로 이동하면 비워집니다.

## 설치

```bash
# 모노레포 루트에서
pnpm install
pnpm --filter context-shelf build
```

`chrome://extensions`에서 개발자 모드를 켜고 `apps/client-chrome/dist`를
"압축해제된 확장 프로그램"으로 로드합니다. 이것으로 끝입니다. 서버 없이 바로
쓸 수 있습니다.

확장 ID는 `public/manifest.json`의 공개 `key`로 고정되어 있어, 어느 경로에서
로드해도 `khnemlddgmpikkldkjnicigkfgpfmakb`입니다. 그래서 Chrome 저장소(메모·설정)와
Context Server의 `ALLOWED_ORIGINS`가 설치 경로와 무관하게 유지됩니다. 짝이
되는 개인 키는 저장소에 두지 않습니다.

> 이 `key`가 없던 예전 빌드는 ID가 달랐습니다. 예전 빌드의 Chrome 저장소는
> 새 ID로 옮겨지지 않으므로, 연결 문자열은 한 번 다시 붙여 넣어야 합니다.
> 서버에 동기화돼 있던 메모는 그대로 다시 보입니다.

## 동기화 (선택)

설정(톱니바퀴)의 서버 주소 칸 하나로 연결합니다. 연결하면 메모가 뒤에서 그
서버로도 전송됩니다. 방법을 고르는 화면은 없고, 넣은 값에 따라 정해집니다.

**로그인해서 연결 (기본)** — 서버 주소(`https://context.example.com`)만 넣으면
**로그인해서 연결** 버튼이 켜집니다. 누르면 로그인 창(Cloudflare Access)이
열리고, 로그인하면 서버가 이 확장 전용 토큰을 발급합니다.

- 서버에 로그인 연결이 설정돼 있지 않으면 창을 열지 않고 "연결 문자열을
  쓰라"고 안내합니다.
- 로그인 창을 닫음 / 서버가 로그인을 확인하지 못함 / 허용되지 않은 이메일 /
  응답이 내 요청과 불일치 / 토큰 교환 실패를 각각 구분해 표시합니다.
- 토큰은 URL에 실리지 않습니다. 창에는 일회용 코드만 돌아오고, 확장만 아는
  검증값(PKCE)과 함께 교환합니다.
- 이렇게 받은 토큰은 **연결 해제** 때 서버에서도 폐기됩니다.
- `identity` 권한은 이 로그인 창을 여는 데만 씁니다.

**연결 문자열 (대안)** — 로컬 서버나 로그인을 설정하지 않은 서버는 아래 한
줄을 같은 칸에 붙여 넣으면 바로 연결됩니다. 주소와 token을 따로 넣는 칸은
없습니다.

```text
<서버 주소>#<토큰>        예: https://context.example.com#ctx_<token>
```

- 이 줄은 `apps/server-context`의 `pnpm token:create`가 출력합니다. 이미 token이
  있으면 서버 주소와 `#`로 이어 직접 만들어도 됩니다.
- 붙여 넣는 즉시 형식을 검사해 저장하고, 서버에 한 번 요청해 결과(연결됨 /
  토큰 거부 / 읽기 권한 없음 / 서버에 닿지 않음)를 보여 줍니다. 서버가 잠시
  꺼져 있어도 연결은 저장되며 메모는 대기했다가 전송됩니다.
- 형식이 틀리면(주소만 붙여 넣음, 토큰이 잘림, http(s)가 아님 등) 이유를 알려
  주고 아무것도 저장하지 않습니다.
- 붙여 넣은 값과 token은 화면에 다시 표시하지 않습니다. 연결된 뒤에는 서버
  호스트만 보입니다.
- **연결 해제**는 서버 주소와 token을 지웁니다. 메모와 전송 대기 항목은 기기에
  남습니다. 붙여 넣은 token은 다른 곳에서도 쓸 수 있으므로 서버에서 폐기하지
  않습니다.
- 예전 방식(주소·token 따로 입력)으로 연결해 둔 설치는 저장 형식이 같아
  그대로 연결된 상태로 동작합니다.

로컬 `http://127.0.0.1:17001`과 배포한 Cloudflare Worker 모두 가능합니다.
서버 준비 절차는 [`docs/setup-modes.md`](../../docs/setup-modes.md)를 따르세요.

- 서버가 없거나 꺼져 있어도 저장은 막히지 않습니다. 보내지 못한 메모는 전송
  대기열(outbox)에 남습니다.
- 대기열은 자동으로 다시 보냅니다: 브라우저 시작 시, 패널을 열 때, 네트워크가
  돌아왔을 때, 그리고 주기적으로(실패할 때마다 1분 → 2분 → 4분 … 최대
  30분 간격). 설정 화면의 "지금 보내기" 버튼은 기다리지 않고 바로 시도합니다.
- 서버가 연결돼 있으면 현재 탭의 메모 개수(배지)와 목록을 위해 **보고 있는
  탭의 URL을 내 Context Server로 조회**합니다. 서버를 연결하지 않으면 어떤
  URL도 기기 밖으로 나가지 않습니다.

## 권한

| 권한 | 쓰는 곳 |
| --- | --- |
| `storage` | 메모, 전송 대기열, 설정 |
| `tabs` | 보고 있는 탭의 URL·제목 |
| `sidePanel` | 사이드 패널 |
| `scripting` + `<all_urls>` | 저장할 때 선택 문장과 영상 재생 시점 읽기, 설정한 Context Server로 요청 |
| `alarms` | 전송 대기열 자동 재시도 |
| `identity` | 로그인해서 연결할 때 로그인 창 열기 (`launchWebAuthFlow`) |
| `clipboardWrite` | 메모 복사 |

`chrome://` 페이지, Chrome 웹 스토어, PDF 뷰어처럼 스크립트 주입이 막힌
페이지에서는 선택 문장·재생 시점 없이 URL과 제목만 붙여 저장합니다.

## 저장 데이터

`chrome.storage.local`의 `contextShelf:v1` 키에 schema v4로 보관합니다.

```ts
type AppData = {
  schemaVersion: 4
  memos: Array<{
    id: string            // Context Server로 보내는 capture의 id와 같습니다
    url: string
    title?: string
    note: string
    selectedText?: string
    mediaTimeSeconds?: number
    createdAt: string
  }>
  sync: { mode, endpointUrl, brainEndpointUrl, outbox, developerMode }
}
```

v1–v3(프로젝트·세션 구조)에서 올라올 때 기존 메모와 전송 대기열은 모두
유지됩니다. 마이그레이션 직전의 원본은 `contextShelf:legacy-backup:v3` 키에 한
번 보관합니다. v1–v3가 모든 설치에 넣어 두던 데모 메모 두 개만 제외합니다.

`저장된 설정을 열지 못했습니다` 화면이 보이면 **다시 시도**하세요. 이 화면은
Chrome 저장소 오류가 기존 메모와 설정을 덮어쓰지 않도록 막습니다.

## Daily Summary (선택)

헤더의 `오늘 요약`은 선택한 날짜와 브라우저 시간대를 로컬 Brain Server로 보내
그날의 메모를 요약합니다. Brain Server 주소 기본값은
`http://127.0.0.1:17002`이며 설정에서 바꿀 수 있습니다. Chrome 요청을
허용하려면 `server-brain`을 확장 origin과 함께 실행합니다.

```sh
BRAIN_ALLOWED_ORIGINS=chrome-extension://khnemlddgmpikkldkjnicigkfgpfmakb \
CONTEXT_SERVER_URL=http://127.0.0.1:17001 \
CONTEXT_SERVER_TOKEN=ctx_<token> \
BRAIN_MODEL=<ollama-model> \
pnpm --filter server-brain dev
```

요약 결과는 사이드 패널에만 표시되고 별도 기록으로 저장되지 않습니다.

## 개발

```bash
pnpm --filter context-shelf dev        # Vite 개발 서버 (확장 API 없이 UI만)
pnpm --filter context-shelf verify     # typecheck + test + build
```

- `src/App.tsx`: 사이드 패널·옵션 페이지 UI
- `src/background.ts`: 아이콘 클릭/단축키, 전송 대기열 재시도, 배지
- `src/storage.ts`: 저장소 schema와 마이그레이션, 잠금이 걸린 갱신
- `src/connectionString.ts`, `src/connection.ts`: 주소·연결 문자열 파싱과 연결/해제
- `src/accessLogin.ts`: 로그인 연결(state, PKCE, 코드 교환)
- `src/outboxSync.ts`: 대기열 전송과 백오프
- `src/pageNotes.ts`, `src/normalizeUrl.ts`: 페이지 기준 묶기와 기기·서버 메모 병합
