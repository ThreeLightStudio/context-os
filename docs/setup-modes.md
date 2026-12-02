# Context OS 설치 모드

로컬 서비스 포트 정책은 [`local-ports.md`](local-ports.md)를 따릅니다.

Context OS의 기본 경로는 **Chrome 확장 하나**입니다. 메모는 항상 기기에 먼저 저장되고, 서버 동기화와 MCP는 필요할 때 얹는 선택 사항입니다.

| 단계 | 필요한 경우 | 메모 위치 | 필요한 것 |
| --- | --- | --- | --- |
| 0. 확장만 (기본) | 한 브라우저에서 보면서 적기 | Chrome 확장 로컬 저장소 | 없음 |
| 1. 로컬 Context Server | 로컬에서 MCP로 읽기, 동기화 동작 확인 | 기기 + 로컬 Worker/D1 | Wrangler |
| 2. Cloudflare D1 동기화 | 여러 기기, 기기 밖 보관 | 기기 + 내 Cloudflare Worker/D1 | Cloudflare 계정 |
| + 로그인 연결 | 토큰 복사 없이 로그인으로 확장 연결 | (연결 방법만 바뀜) | 2 + 사용자 도메인 + Cloudflare Access |
| + MCP | 에이전트가 페이지의 메모를 읽기 | (서버의 기록을 읽기만 함) | 1 또는 2 |

어느 단계에서도 메모 저장은 서버를 기다리지 않습니다. API token과 실제 설정 파일은 저장소에 커밋하지 않습니다.

## 0. 확장만 사용 (기본)

```sh
pnpm install
pnpm --filter context-shelf build
```

`chrome://extensions`에서 개발자 모드를 켜고 `apps/client-chrome/dist`를 압축 해제된 확장 프로그램으로 로드합니다. 툴바 아이콘을 누르면 사이드 패널이 열리고 바로 적을 수 있습니다. 고를 것도, 연결할 것도 없습니다.

확장 ID는 manifest의 공개 `key`로 고정되어 있어 어느 경로에서 로드해도 `khnemlddgmpikkldkjnicigkfgpfmakb`입니다. 아래 단계의 `ALLOWED_ORIGINS`는 모두 이 값을 씁니다.

사용법은 [Chrome 가이드](../apps/client-chrome/README.md)를 보세요.

## 1. 로컬 Context Server (선택)

### 1) 로컬 Worker/D1 준비

```sh
cd apps/server-context
cp wrangler.jsonc.example wrangler.jsonc
cp .dev.vars.example .dev.vars
```

`.dev.vars`에는 고정된 확장 origin이 이미 들어 있습니다.

```dotenv
ALLOWED_ORIGINS=chrome-extension://khnemlddgmpikkldkjnicigkfgpfmakb
```

`wrangler.jsonc`와 `.dev.vars`는 개인 설정이 들어갈 수 있어 Git이 무시합니다.

```sh
pnpm db:migrate:local
pnpm token:create -- --local --name local --read --write
pnpm dev
```

`token:create`는 token과 **연결 문자열** 한 줄을 한 번만 출력합니다. 다시 볼 수 없으니 비밀번호 관리자에 보관합니다.

```text
Token:
ctx_<token>

Connection string (paste into Context Shelf settings):
http://127.0.0.1:17001#ctx_<token>
```

연결 문자열의 형식은 `서버주소#토큰`입니다. 그 이상은 없으므로, 이미 가진 token과 서버 주소를 `#`로 이어 직접 만들어도 됩니다. Worker는 `http://127.0.0.1:17001`에서 실행되고, 로컬 D1 데이터는 `apps/server-context/.wrangler` 아래에 보관됩니다.

### 2) 확장 연결

확장 **설정**의 서버 주소 칸에 위 한 줄을 붙여 넣습니다(`#`가 들어 있으면 연결 문자열로 처리합니다). 로컬 서버는 Access 뒤에 둘 수 없으므로 항상 이 방식으로 연결합니다. 붙여 넣는 즉시 형식을 검사해 저장하고 서버에 한 번 요청해 결과를 보여 줍니다. 형식이 틀리면 무엇이 틀렸는지 알려 주고 아무것도 저장하지 않습니다. 붙여 넣은 값과 token은 화면에 다시 표시되지 않습니다. 연결 전에 적어 둔 메모가 있으면 연결 즉시 뒤에서 전송됩니다. 연결을 끊으려면 같은 화면의 **연결 해제**를 누릅니다(메모와 전송 대기 항목은 기기에 남습니다).

확인할 것:

- 설정 화면에 "연결됨: 127.0.0.1:17001"이 표시됩니다.
- 메모를 하나 남기면 "저장하고 Context Server에 동기화했습니다"가 표시됩니다.
- `pnpm dev`를 멈춘 상태에서 메모를 남겨도 저장되고 "전송 대기" 표시가 붙습니다. 서버를 다시 켜면 1분 안팎(실패가 이어졌다면 최대 30분 간격)으로, 또는 설정의 **지금 보내기**로 전송됩니다.

## 2. Cloudflare D1 동기화 (선택)

이 흐름의 명령은 Cloudflare 계정의 상태를 바꿉니다. 데이터베이스 생성, 원격 migration, token 생성, 배포 전에 항상 계정과 대상 이름을 확인하세요.

### 1) Cloudflare 계정 확인

```sh
cd apps/server-context
cp wrangler.jsonc.example wrangler.jsonc
pnpm exec wrangler login
pnpm exec wrangler whoami
```

`whoami` 결과가 배포할 계정인지 확인한 뒤에만 다음 단계로 진행합니다.

### 2) D1과 Worker 설정

`db-context` D1 데이터베이스를 만들고 출력된 `database_id`를 복사합니다.

```sh
pnpm exec wrangler d1 create db-context
```

복사한 `wrangler.jsonc`에서 다음 값을 설정합니다.

- `name`: `server-context`
- `d1_databases[0].database_id`: 방금 생성한 D1 ID
- `vars.ALLOWED_ORIGINS`: `chrome-extension://khnemlddgmpikkldkjnicigkfgpfmakb` (example 파일에 이미 들어 있는 고정 확장 origin)
- 세 `ratelimits[*].namespace_id`: 계정에서 겹치지 않는 고유 namespace ID 세 개. POST, GET, DELETE에 각각 다른 값을 사용합니다.

`database_id`와 rate-limit namespace ID가 placeholder가 아닌지 다시 확인합니다.

### 3) 원격 migration, token, 배포

아래 세 명령은 원격 D1 또는 Worker를 변경합니다. 배포를 먼저 해야 Worker 주소를 알 수 있습니다.

```sh
pnpm db:migrate:remote
pnpm run deploy
pnpm token:create -- --remote --name primary --read --write --url https://<배포 출력의 Worker 주소>
```

`--url`(또는 환경 변수 `CONTEXT_SERVER_URL`)로 서버 주소를 주면 `token:create`가 연결 문자열까지 출력합니다. 배포된 Worker의 주소는 스크립트가 알 수 없으므로, 주지 않으면 token만 출력하고 조합 방법(`https://<Worker 주소>#ctx_<token>`)을 안내합니다. 원격 token의 주소 기본값은 없습니다. `--local`일 때만 `http://127.0.0.1:17001`을 기본으로 씁니다.

배포 전후에는 다음을 확인합니다.

```sh
pnpm exec wrangler d1 info db-context
pnpm exec wrangler d1 migrations list db-context --remote
pnpm token:list -- --remote
```

기본 연결 방법은 아래 [로그인으로 연결하기](#로그인으로-연결하기-cloudflare-access-선택-권장)입니다. Access를 설정하지 않는다면 출력된 연결 문자열 한 줄을 확장 **설정**의 서버 주소 칸에 붙여 넣습니다. 이미 token이 있다면 새로 만들 필요 없이 `https://<Worker 주소>#ctx_<token>`으로 직접 조합해 붙여 넣으면 됩니다. 기존 token은 그대로 유효합니다.

### 로그인으로 연결하기: Cloudflare Access (선택, 권장)

토큰을 CLI로 만들어 복사하는 대신, 확장에 서버 주소만 넣고 로그인 창에서 로그인하면 Worker가 이 확장용 토큰을 발급합니다. 2단계(Cloudflare 배포)를 마친 뒤 아래를 추가로 설정합니다. 설정하지 않으면 이 기능은 꺼져 있고(해당 경로는 없는 것처럼 404), 연결 문자열 방식은 그대로 쓸 수 있습니다.

핵심 규칙: **Access로 보호하는 것은 `/connect` 경로 하나뿐입니다.** `/v1/*`(기록 API, 코드 교환, 토큰 자기 폐기)는 반드시 Access 밖에 두세요. 확장·MCP 등은 Bearer 토큰으로 `/v1/*`을 호출하며 로그인 화면을 통과할 수 없습니다.

#### 1) Worker에 사용자 도메인 연결

Workers & Pages → 해당 Worker → Settings → Domains & Routes에서 내 도메인(예: `context.<내 도메인>`)을 연결합니다.

대시보드 대신 `wrangler.jsonc`에 적어 두면 배포할 때마다 유지됩니다. `routes`를 넣으면 배포 시 `workers.dev` 주소가 기본으로 꺼지므로, 기존 `workers.dev` 주소를 쓰는 클라이언트(MCP, 예전 확장)가 있으면 `workers_dev`를 함께 켭니다.

```jsonc
"workers_dev": true,
"routes": [{ "pattern": "context.<내 도메인>", "custom_domain": true }],
```

Cloudflare 문서는 `workers.dev` 주소의 Access를 "그 Worker의 URL 전체를 보호"하는 것으로만 설명하고, `workers.dev`에서 경로 하나만 보호하는 애플리케이션은 문서화하지 않았습니다. 전체를 보호하면 `/v1/*`까지 로그인 뒤로 들어가 동기화가 깨지므로, 이 기능은 사용자 도메인에서 설정하세요. Worker 설정의 `workers.dev` Access 옵션은 켜지 않습니다.

#### 2) Access 애플리케이션 만들기

1. **Zero Trust → Access controls → Applications → Create new application → Self-hosted and private**
2. **Add public hostname**에서 위 도메인을 고르고 **Path**에 `connect`를 입력합니다. (Path를 비우면 도메인 전체가 보호됩니다. 비우지 마세요.)
3. **Access policies**에 정책을 추가합니다: Action **Allow**, 규칙 **Include** → 선택자 **Emails** → 본인 이메일. Access 애플리케이션은 기본이 거부라서 이 이메일만 통과합니다.
4. **Session Duration**을 정하고 저장합니다.
5. 애플리케이션을 다시 열어 **Edit → Additional settings**에서 **Application Audience (AUD) Tag**를 복사합니다.

#### 3) Worker 변수와 배포

실제 `wrangler.jsonc`(git 무시)의 `vars`에 넣습니다. 실제 값은 저장소에 커밋하지 않습니다. 대시보드에서만 넣은 변수는 다음 `wrangler deploy` 때 설정 파일의 값으로 덮어써지므로, 파일에 적어 두는 쪽이 안전합니다.

| 변수 | 값 |
| --- | --- |
| `ACCESS_TEAM_DOMAIN` | `https://<team-name>.cloudflareaccess.com` |
| `ACCESS_AUD` | 위에서 복사한 AUD Tag |
| `ACCESS_ALLOWED_EMAILS` | (선택) 쉼표로 구분한 이메일. Access 정책과 별개로 Worker가 한 번 더 대조합니다 |
| `ALLOWED_ORIGINS` | `chrome-extension://khnemlddgmpikkldkjnicigkfgpfmakb` (로그인 후 돌아갈 주소도 이 확장 ID에서만 허용됩니다) |

```sh
pnpm db:migrate:remote     # migration 0005: 일회용 코드 테이블 추가
pnpm run deploy
```

순서는 migration → 변수 → 배포 → Access 애플리케이션 확인입니다. 두 변수 중 하나라도 비어 있으면 Worker는 로그인 연결을 열지 않습니다.

#### 4) 확인

로그인하지 않은 터미널에서:

```sh
curl -i https://<내 도메인>/v1/connect      # 200 {"login":{"path":"/connect"}}
curl -i https://<내 도메인>/v1/records      # Worker의 401 (Access 리다이렉트가 아니어야 함)
curl -i https://<내 도메인>/connect         # Access가 응답 (로그인으로 보냄)
```

그다음 확장 **설정**의 서버 주소 칸에 `https://<내 도메인>`을 넣고 **로그인해서 연결**을 누릅니다. 로그인 창에서 로그인하면 "로그인해서 연결했습니다"가 표시됩니다.

- 발급된 토큰은 `pnpm token:list -- --remote`에 `access:<이메일> <발급 시각>` 이름으로 보이고, 권한은 읽기·쓰기입니다(삭제 권한 없음). `pnpm token:revoke`로 폐기할 수 있습니다.
- 확장에서 **연결 해제**를 누르면 로그인으로 받은 토큰은 서버에서도 폐기됩니다. 붙여 넣은 토큰은 다른 클라이언트와 함께 쓸 수 있으므로 서버에서 폐기하지 않습니다.
- 로그인할 때마다 새 토큰이 발급됩니다. 쓰지 않는 예전 토큰은 `token:list`로 확인해 폐기하세요.

확장이 보여 주는 실패 안내:

| 안내 | 원인 |
| --- | --- |
| 이 서버는 로그인 연결이 설정돼 있지 않습니다 | Worker 변수 미설정, 또는 예전 Worker |
| 로그인 창이 닫혀 연결하지 않았습니다 | 창을 닫았거나, Access가 이메일을 거부한 화면에서 닫음 |
| 서버가 Access 로그인을 확인하지 못했습니다 | `/connect`가 Access로 보호되지 않음, 또는 팀 도메인·AUD 불일치 |
| 로그인한 이메일이 허용 목록에 없습니다 | `ACCESS_ALLOWED_EMAILS`에 없음 |

실제 배포에서 확인한 점(2026년 12월, 사용자 도메인 + 일회용 PIN 로그인): Access는 로그인 후 원래 주소의 쿼리 문자열을 유지한 채 `/connect`로 돌려보내고, 로그인 연결이 끝까지 동작합니다. 로그인은 Access가 보호하는 사용자 도메인 주소로 해야 합니다. 같은 Worker의 `workers.dev` 주소를 넣으면 `/connect`가 Access를 거치지 않아 거절됩니다. 서버 쪽 동작과 보안 결정은 [`apps/server-context/README.md`](../apps/server-context/README.md#sign-in-to-connect-cloudflare-access)에 있습니다.

### 이미 배포해 둔 서버를 올릴 때

기존 배포는 다음 세 가지를 맞춰야 새 확장과 온전히 동작합니다. 순서대로 진행하세요.

1. **migration `0004`, `0005` 적용**: `pnpm exec wrangler d1 migrations list db-context --remote`로 미적용 목록을 확인한 뒤 `pnpm db:migrate:remote`. `0004`는 인덱스 하나, `0005`는 로그인 연결용 일회용 코드 테이블을 추가할 뿐 기존 기록·토큰·인덱스는 건드리지 않습니다.
2. **`ALLOWED_ORIGINS` 갱신**: 실제 `wrangler.jsonc`(또는 대시보드 변수)의 값을 `chrome-extension://khnemlddgmpikkldkjnicigkfgpfmakb`로 바꿉니다. 예전 빌드를 당분간 함께 쓴다면 쉼표로 둘 다 넣습니다.
3. **Worker 배포**: `pnpm run deploy`. 새 Worker는 기록을 받을 때 `context.browser.normalizedUrl`을 직접 계산해 저장하고 `mediaTimeSeconds`를 받습니다.

배포 전까지 새 확장이 겪는 일: origin이 허용되지 않아 전송이 실패하거나, 재생 시점이 붙은 메모가 `400`으로 거절됩니다. 어느 쪽이든 메모는 기기에 저장돼 있고 대기열에 남아 있다가 배포 후 자동으로 전송됩니다.

### 예전 기록의 정규화 URL 백필 (결정 사항)

`normalizedUrl`이 생기기 전에 저장된 기록은 저장된 주소가 요청한 주소(또는 그 정규화 형태)와 정확히 같을 때만 그 페이지의 메모로 찾아집니다. 예를 들어 `…watch?v=ID&t=30s`로 저장된 예전 기록은 `…watch?v=ID`를 볼 때 나오지 않습니다.

모두 찾아지게 하려면 예전 기록의 `data`에 `context.browser.normalizedUrl`을 채워 넣는 백필이 필요합니다. 이 저장소에는 백필 스크립트가 없고, 자동으로 실행되지도 않습니다. 기록은 추가만 하는 것이 원칙이므로 기존 행을 수정하는 일은 다음을 정한 뒤 직접 수행해야 합니다.

- 먼저 `wrangler d1 export db-context --remote`로 백업합니다.
- 채우는 값은 반드시 `apps/server-context/src/normalizeUrl.ts`와 같은 규칙으로 계산합니다(SQL만으로는 계산할 수 없으므로 기록을 읽어 계산한 뒤 `json_set`으로 써야 합니다).
- `url` 등 다른 필드는 바꾸지 않습니다. `normalizedUrl`은 서버가 파생하는 값이라 같은 기록의 재전송(idempotent retry) 판정에 영향을 주지 않습니다.

백필하지 않아도 새로 쓰는 메모는 모두 정규화 기준으로 묶입니다.

## MCP: 에이전트가 페이지의 메모 읽기 (선택)

Context Server(1 또는 2)가 있어야 합니다. MCP는 HTTP로 Context API를 호출하며 D1에 직접 접근하지 않습니다.

```sh
cp apps/server-mcp/.env.example apps/server-mcp/.env
# CONTEXT_SERVER_URL, CONTEXT_SERVER_TOKEN 설정 (read 권한이면 충분합니다)
pnpm --filter server-mcp build
pnpm --filter server-mcp start
```

기본은 읽기 전용입니다. `get_page_notes`에 URL이나 제목 일부를 주면 그 페이지의 메모 전체를 시간순으로 돌려줍니다. 도구 목록과 클라이언트 설정은 [MCP 가이드](../apps/server-mcp/README.md)에 있습니다.

## 동결된 구성 요소

다음은 삭제하지 않고 그대로 두지만 더 개발하지 않습니다. 필요하면 각 README의 절차로 지금처럼 쓸 수 있습니다.

- **Raycast** ([`apps/client-raycast`](../apps/client-raycast/README.md)): `pnpm --filter context-os build` 후 Raycast의 **Import Extension**으로 `apps/client-raycast/dist`를 가져오고, **Context Settings**에 Context Server URL과 token을 입력합니다. Raycast로 남긴 기록은 같은 서버에 쌓이며 확장의 **전체 메모**에도 보입니다.
- **음성 헬퍼** ([`apps/voice-capture`](../apps/voice-capture/README.md))
- **Brain / Daily Summary** ([`apps/server-brain`](../apps/server-brain/README.md)): 로컬 OpenAI 호환 모델 런타임이 있을 때만 의미가 있습니다.

  ```sh
  cp apps/server-brain/.env.example apps/server-brain/.env
  pnpm --filter server-brain build
  pnpm --filter server-brain start
  ```

  `.env`의 `CONTEXT_SERVER_URL`과 `CONTEXT_SERVER_TOKEN`에 Context Server를 넣고, Chrome 확장 요청을 허용하려면 `BRAIN_ALLOWED_ORIGINS=chrome-extension://khnemlddgmpikkldkjnicigkfgpfmakb`도 설정합니다.

## 운영 안전 수칙

- 실제 `wrangler.jsonc`, `.dev.vars`, `.env`, `ctx_…` token, 연결 문자열(token이 들어 있습니다), `.wrangler` 데이터는 커밋하거나 공유하지 않습니다. 확장 ID를 고정하는 개인 키(`.pem`)도 저장소에 두지 않습니다. manifest에는 공개 키만 들어 있습니다.
- 로컬 D1을 옮기거나 백업할 때는 `wrangler d1 export db-context --local`을 사용하고, 내보낸 데이터는 별도로 보호합니다.
- Cloudflare에서 기기를 분실하거나 token이 노출되면 `pnpm token:revoke -- --remote --id <token-id>`로 즉시 폐기하고 새 token을 만듭니다.
- 확장에 `저장된 설정을 열지 못했습니다`가 표시되면 **다시 시도**해 기존 Chrome 저장소를 보호하세요.
- manifest `key`가 없던 예전 빌드는 확장 ID가 달라 Chrome 저장소가 분리돼 있습니다. 새 빌드에서는 한 번 다시 연결하세요(로그인 연결, 또는 연결 문자열 `https://<서버 주소>#ctx_<token>`). 예전 빌드에 보내지 못한 메모가 남아 있다면, 그 빌드를 지우기 전에 서버를 연결해 전송을 끝내세요.

## 외부 진입점 운영 모델

Context OS의 서비스는 하나로 합쳐지지 않습니다. 선택적인 gateway가 단일 public origin 뒤에서 다음 경로를 서비스별로 전달할 수 있습니다.

- `/v1/*` → `server-context`
- `/mcp` → `server-mcp`
- `/brain/v1/*` → 초기에는 local-only 예약 경로

따라서 `server-context`는 계속 Wrangler/local D1 또는 배포된 Cloudflare Worker로 실행하고, `server-mcp`와 `server-brain`은 로컬 프로세스로 실행하거나 배포된 Context Worker를 호출하는 Hybrid 구성으로 사용할 수 있습니다. public gateway를 선택하더라도 기존 Worker 배포, D1, migration, token 운영은 바뀌지 않습니다. 로컬 포트는 개발용이며 public API 계약이 아닙니다.

전체 구성 예시는 [`external-entrypoint.md`](external-entrypoint.md)를 참고하세요.
