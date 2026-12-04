# Context OS

> [!NOTE]
> **이 저장소는 보관 상태입니다.** Chrome 확장은 **[Webside](https://github.com/ThreeLightStudio/webside)** 로 이어집니다. 서버와 계정 없이 모든 메모를 브라우저에만 두는 메모 확장입니다. 그 저장소는 준비 중이며, 준비되면 공개됩니다.
>
> 여기에는 이전 설계의 기록이 남습니다. 선택 동기화가 있던 확장, Context Server, MCP 어댑터, Raycast 클라이언트, 그리고 거기에 이르기까지의 이력입니다. 이 저장소의 코드는 더 관리하지 않습니다.

브라우저에서 보고 있는 글·영상에 붙여서 적고, 나중에 브라우저나 에이전트로 다시 꺼내 봅니다.

[English](README.md) · [Chrome 확장](apps/client-chrome/README.md) · [설치 모드](docs/setup-modes.md) · [Context API](apps/server-context/README.md) · [MCP 어댑터](apps/server-mcp/README.md) · [MIT](LICENSE)

단위는 **본 것**, 곧 URL 하나입니다. 메모는 그 아래에 시간순으로 달립니다. 먼저 골라야 하는 프로젝트·세션·분류가 없습니다. 한 줄만 적는 것과 보면서 계속 적는 것은 같은 입력창에서 하는 같은 동작입니다. 저장할 때 확장이 페이지 주소와 제목, 선택해 둔 문장, 그리고 페이지에 영상이 있으면 재생 시점을 함께 붙입니다.

기본 경로는 Chrome 확장 하나입니다. 메모는 항상 기기에 먼저 저장됩니다. Context Server(Cloudflare Worker + D1)와 MCP 어댑터는 그 위에 얹는 선택 사항으로, 여러 기기 동기화와 에이전트의 페이지 메모 조회에 씁니다.

**Context OS는 작업을 이어서 하게 해 주는 도구가 아닙니다.** 하던 일의 방향과 다음 판단을 다시 잡는 일은 [StateCarry](https://github.com/ThreeLightStudio/statecarry)의 영역입니다. Context OS는 본 것 옆에 적은 것을 보관할 뿐입니다. 이 저장소가 둘 사이의 자동 통합을 입증하지는 않습니다.

## 시작: 확장만으로

워크스페이스는 pnpm **11.21.0**과 Turborepo를 사용합니다. 저장소 루트에서 실행합니다.

```sh
pnpm install
pnpm --filter context-shelf build
```

`chrome://extensions`에서 `apps/client-chrome/dist`를 압축 해제된 확장으로 로드합니다. 툴바 아이콘을 눌러 사이드 패널을 열고, 적고, `⌘↵` / `Ctrl+↵`를 누릅니다. 설정은 이것이 전부이며 어떤 것도 기기 밖으로 나가지 않습니다. 단축키, 툴바 배지, 같은 페이지로 보는 기준은 [Chrome 가이드](apps/client-chrome/README.md)에 있습니다.

확장 ID는 manifest의 공개 `key`로 고정되어 있어(`khnemlddgmpikkldkjnicigkfgpfmakb`) 설치 경로가 바뀌어도 저장소와 서버 origin이 바뀌지 않습니다.

## 선택 계층

| 계층 | 추가하는 때 | 달라지는 점 |
| --- | --- | --- |
| [Context Server](apps/server-context/README.md) — Worker + D1, 로컬 또는 내 Cloudflare 계정 | 메모를 여러 기기에서 보거나 에이전트가 읽게 하고 싶을 때 | 서버 주소를 넣고 로그인해서 연결합니다. Cloudflare Access가 로그인 화면을 띄우고, Worker가 이를 검증해 확장 전용 토큰을 발급합니다. Access가 없는 서버나 로컬 서버는 `pnpm token:create`가 출력하는 연결 문자열 한 줄(`서버주소#토큰`)을 같은 칸에 붙여 넣습니다. 확장은 여전히 기기에 먼저 저장한 뒤, 뒤에서 각 메모를 보내고 도착할 때까지 다시 시도합니다. 서버가 연결돼 있는 동안에는 보고 있는 탭의 URL을 **내** 서버에 조회해 그 페이지의 메모를 보여 줍니다. |
| [MCP 어댑터](apps/server-mcp/README.md) | 어떤 페이지에 내가 적은 것을 에이전트가 읽게 하고 싶을 때 | `get_page_notes`가 URL이나 제목으로 그 페이지의 메모를 돌려주고, `search_context`와 `get_recent_contexts`도 페이지·선택 문장·재생 시점을 포함합니다. 기본은 읽기 전용입니다. |

로컬 Worker/D1 준비와 명시적인 원격 migration·배포 단계는 [설치 모드](docs/setup-modes.md)를 따르세요. 배포는 내 Cloudflare 계정에 직접 운영하는 구성이며 관리형 동기화 서비스가 아닙니다.

```sh
pnpm dev:chrome                      # Vite 개발 서버에서 확장 UI
pnpm dev:server                      # 로컬 D1의 Context Server (개인 wrangler.jsonc 필요)
pnpm --filter server-mcp dev         # Context API 위의 MCP 어댑터
```

### MCP 요약

MCP는 HTTP로 Context API를 호출하며 D1에 직접 접근하지 않습니다. 복사한 환경 파일에 `CONTEXT_SERVER_URL`과 `CONTEXT_SERVER_TOKEN`을 설정합니다.

```sh
cp apps/server-mcp/.env.example apps/server-mcp/.env
pnpm --filter server-mcp build
pnpm --filter server-mcp start
```

기본 모드는 읽기 전용입니다. `CONTEXT_MCP_MODE=read-write`는 `create_context`와 `update_context`를 추가하며, 수정은 기록을 바꾸지 않고 새 리비전을 추가합니다. Streamable HTTP는 별도의 `CONTEXT_MCP_HTTP_TOKEN`을 설정하고 `pnpm --filter server-mcp start:http`로 실행합니다(`http://127.0.0.1:17003/mcp`). 자세한 내용은 [MCP 가이드](apps/server-mcp/README.md)에 있습니다.

## 확인할 경계

| 결정 | 의미 | 볼 곳 |
| --- | --- | --- |
| 메모는 무엇보다 먼저 기기에 저장합니다. | 저장이 서버를 기다리거나 서버 때문에 실패하지 않습니다. 보내지 못한 메모는 대기열에 남아 브라우저 시작 시, 네트워크 복귀 시, 간격을 늘려 가는 타이머로 다시 전송됩니다. | [저장소와 마이그레이션](apps/client-chrome/src/storage.ts) · [대기열 동기화](apps/client-chrome/src/outboxSync.ts) |
| 페이지는 정규화한 URL로 식별합니다. | 추적 파라미터, 해시, YouTube 타임스탬프·단축 링크 변형이 확장·서버·MCP 모두에서 한 페이지로 모입니다. 서버는 기록을 쓸 때 이 값을 저장합니다. 그 필드가 생기기 전의 기록은 백필하기 전까지 저장된 주소 그대로만 일치합니다. | [normalizeUrl](apps/server-context/src/normalizeUrl.ts) · [서버 계약](apps/server-context/README.md) |
| 작은 텍스트 기록을 기기 토큰의 권한으로 보호합니다. | 같은 ID의 동일 요청 재시도는 중복 저장하지 않고, 다른 내용이면 충돌합니다. 기록 쓰기는 추가 방식이며 별도 `delete` 권한으로 제거할 수 있습니다. | [API 구현](apps/server-context/src/index.ts) · [기록 검증](apps/server-context/src/record.ts) · [API 테스트](apps/server-context/test/index.test.ts) |
| 로그인 연결에서 토큰은 URL에 실리지 않습니다. | Access는 `/connect`만 보호하고, Worker가 Access JWT를 직접 검증하며 설정하지 않으면 꺼져 있습니다. 브라우저에는 일회용 코드만 전달되고, PKCE 검증값과 함께 읽기·쓰기 토큰으로 교환됩니다. 돌아갈 주소는 허용된 확장의 콜백으로 제한됩니다. | [Access 검증](apps/server-context/src/access.ts) · [연결 흐름](apps/server-context/src/connect.ts) · [테스트](apps/server-context/test/connect.test.ts) |
| MCP는 Context API 위의 선택적인 조회 계층입니다. | D1에 직접 접근하지 않고, 쓰기 모드에서도 새 리비전을 추가합니다. | [MCP 도구](apps/server-mcp/src/tools.ts) · [MCP 테스트](apps/server-mcp/test/pages.test.ts) |

Context API는 크기가 제한된 텍스트와 지원하는 메타데이터를 받습니다. 첨부 파일·스크린샷·HTML·DOM 콘텐츠 업로드는 지원하지 않습니다. D1에는 토큰의 해시를 저장합니다. 원래 토큰, 실제 설정, 기록 데이터는 Git에 넣지 마세요. 제한과 권한은 [서버 계약](apps/server-context/README.md)에 있습니다.

## 저장소 구성

| 경로 | 역할 | 상태 |
| --- | --- | --- |
| [`apps/client-chrome`](apps/client-chrome/README.md) | Context Shelf: 보고 있는 페이지에 붙이는 메모, 기기 우선 저장과 백그라운드 동기화 | 활성 — 프로젝트의 중심 |
| [`apps/server-context`](apps/server-context/README.md) | Worker + D1 기록 API, 검증, 기기 토큰 권한, 정규화 URL 기준 페이지 조회 | 활성 — 선택적인 동기화 대상 |
| [`apps/server-mcp`](apps/server-mcp/README.md) | 페이지 기준으로 메모를 읽는 stdio / Streamable HTTP MCP 어댑터 | 활성 — 선택 |
| [`apps/client-raycast`](apps/client-raycast/README.md) | Raycast 기록·조회 클라이언트 | 동결 — 그대로 두며 개발하지 않음 |
| [`apps/voice-capture`](apps/voice-capture) | macOS 음성 기록 헬퍼 | 동결 |
| [`apps/server-brain`](apps/server-brain/README.md) | 로컬 모델 오케스트레이션(Daily Summary) | 동결 |
| [`apps/server-gateway`](apps/server-gateway) | 외부 진입점 계약([문서](docs/external-entrypoint.md)) | 계약만 |

동결된 구성 요소도 계속 빌드되고 같은 Context API를 사용하지만, 새 작업은 브라우저 경로에 들어갑니다. 이들이 남긴 기록(`context-os:event:v1` 헤더가 붙은 예전 Work 기반 기록 포함)은 계속 읽을 수 있습니다. 이 저장소에 모바일 클라이언트 계획은 없습니다. URL 정규화 모듈은 활성 앱 세 곳에 복제되어 있고 `pnpm test:repo`가 동일함을 강제합니다. 공유 패키지는 그 이상을 공유할 필요가 생길 때 추가합니다.

## 상태와 검사

이 저장소는 소스와 설치 가이드를 제공하며 GitHub Release는 없습니다. 위의 브라우저 중심 재구성 이전인 소스 버전 [`019e405`](https://github.com/ThreeLightStudio/context-os/commit/019e405264b241241fe2fc2bfb6766f450ff613c)의 [CI는 성공](https://github.com/ThreeLightStudio/context-os/actions/runs/32220575284)했습니다. 이 결과가 특정 서비스의 배포나 기기에서의 수락을 입증하지는 않습니다.

```sh
pnpm verify
```

루트 명령은 저장소 테스트와 각 패키지의 lint·타입 검사·테스트·빌드를 실행합니다.

### 예전 빌드에서 옮겨 올 때

- manifest `key`가 없던 빌드는 설치 경로마다 확장 ID가 달랐습니다. Chrome 저장소는 ID에 묶이므로 ID가 고정된 빌드는 빈 기기 저장소로 시작합니다. 한 번 다시 연결하세요(로그인, 또는 연결 문자열 `https://<서버 주소>#ctx_<token>`). 서버에 동기화돼 있던 메모는 다시 보입니다.
- 배포된 Context Server는 `ALLOWED_ORIGINS`에 고정 origin `chrome-extension://khnemlddgmpikkldkjnicigkfgpfmakb`를 허용해야 하고, 재생 시점이 붙은 메모를 받으려면 migration `0004`와 현재 Worker가 필요합니다(로그인 연결에는 migration `0005`와 Access 변수도 필요합니다). 그 전까지 해당 메모는 확장의 대기열에서 기다리며 사라지지 않습니다.
- `normalizedUrl`이 생기기 전에 저장된 기록은 저장된 주소와 정확히 같을 때만 찾아집니다. 백필은 별도로 결정해야 하는 작업이며 [설치 모드](docs/setup-modes.md)에 설명되어 있습니다.

## 라이선스

[MIT](LICENSE).
