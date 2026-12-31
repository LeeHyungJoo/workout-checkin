# TVA-Fit 개발자 안내

## 로컬 실행과 테스트

프로젝트 폴더에서 Node.js 24.2 이상으로 실행합니다. Windows에서는 `start.cmd`로 서버와 브라우저를 함께 열 수 있습니다.

```powershell
node app/server.mjs
```

기본 주소는 [로컬 미리보기](http://127.0.0.1:3210/)입니다. 기본 DB는 작업 폴더의 `workouts.sqlite`이며 서버가 시작할 때 필요한 테이블을 준비합니다. 경로는 `DATA_FILE`, 수신 주소와 포트는 `HOST`, `PORT`로 지정합니다.

```powershell
node --test "tests/*.test.mjs"
```

## 수정할 위치

| 영역 | 파일과 역할 |
|---|---|
| 화면·문구 | `app/index.html`의 CSS, 상태 정의 `variants`, 안내 문구 `copy`·`errors`. Android WebView에서도 같은 화면을 사용합니다. |
| 계정·그룹 | `app/accounts.mjs`는 로그인·그룹 관리, `app/mode.mjs`는 개인·그룹 모드와 기록 조회를 담당합니다. |
| 투표·마감·알림 | `app/review.mjs`, `db/migration-review-notices.sql`, `db/migration-inbox.sql`. [판정 및 데이터 규칙](REVIEW.md) |
| 사진 제출 | `app/photo-auth.mjs`에서 원본의 촬영 시각을 확인합니다. [사진 검증 규칙](EXIF.md) |
| 서버·로그 | 로컬 진입점은 `app/server.mjs`, 운영 진입점은 `app/worker.mjs`, 공통 장애 로거는 `app/incident-log.mjs`입니다. |

## 웹 배포

운영 대상은 Cloudflare Worker `ounwan-workout`, D1 바인딩은 `DB`입니다. Google 로그인에는 Worker의 `GOOGLE_CLIENT_ID`·`GOOGLE_CLIENT_SECRET`과 Google OAuth 리디렉션 주소 `https://ounwan-workout.prism9411.workers.dev/auth/google/callback`이 필요합니다.

저장소 루트에서 배포 스크립트를 실행합니다. 운영 DB 마이그레이션을 적용한 후 Worker를 배포하고 운영 페이지 응답을 확인합니다.

```powershell
./scripts/deploy-web.ps1
```

기존 버전에서 이미 오늘 승인받아 검증 참여일이 내일로 예약된 회원도 당일부터 참여시키려면, Worker 배포 후 아래 마이그레이션을 1회 실행합니다. 실행 시점의 한국 날짜에 해당하는 예약 가입만 앞당기며 기존 게시물·투표·이전 날짜 판정은 그대로 유지합니다. 다른 그룹에 소속된 전환 대기 회원은 제외합니다. 운영 DB 백업을 확인한 후 실행하세요.

```powershell
npx.cmd wrangler@4 d1 execute ounwan-workout --remote --file db/migration-same-day-membership.sql --yes
```

Google 로그인 전환은 기존 D1을 그대로 사용합니다. 이전 버전에서 연동을 마친 회원은 Google의 식별자(google_sub)로 기존 account_users.member를 찾습니다. 운동·소명·투표·알림·그룹 소속과 그룹장 권한은 이 ID를 계속 참조하므로 복사나 ID 재발급이 필요하지 않습니다. 처음 가입하는 계정에만 새 ID를 부여합니다.

아래 명령은 미연동 회원 전체를 삭제하기로 별도 결정했을 때만 사용합니다. 연동 회원의 기록을 이어받는 절차에서는 실행하지 않습니다. 특정 사용자나 그룹을 예외로 남기는 기능도 없습니다.

~~~powershell
npx.cmd wrangler@4 d1 execute ounwan-workout --remote --file db/migration-purge-non-google.sql
~~~

배포 후 [운영 웹페이지](https://ounwan-workout.prism9411.workers.dev/)에서 제목과 홈 화면을 확인합니다.

## 장애 확인

로컬은 서버 터미널, 운영은 Cloudflare Workers Logs 또는 `npx.cmd wrangler@4 tail`에서 확인합니다. 오류 응답에 `X-Request-ID`가 있으면 같은 값으로 로그의 `id`를 검색하세요.

- **경고**는 로그인 취소, 사진 조건 미충족, 마감 후 투표 같은 요청 실패입니다. **오류**는 로그인 제공자 연동 실패, 서버 예외, 배치 실패 등입니다.
- 로그인은 `login.start`·`login.callback`·`login.poll`, 투표는 `review.vote`, 제출은 `record.submit`·`record.solo`, 자동 마감은 `review.finalize`로 찾습니다.
- GitHub 이슈를 자동 등록하려면 Worker 변수 `INCIDENT_GITHUB_REPO`에 `owner/repo`를 지정하고, `wrangler secret put INCIDENT_GITHUB_TOKEN`으로 해당 저장소의 Issues 쓰기 토큰을 등록합니다. 같은 DB에서 작업별로 한국 날짜당 한 번 전송을 시도합니다. 전송 실패는 `github.issue / delivery_failed`로 기록되며 당일 자동 재시도는 없습니다.

## Android 릴리스

최초 1회 Windows에서 GitHub CLI로 저장소 관리자 계정에 로그인하고 `./scripts/setup-android-release.ps1`을 실행합니다. 스크립트는 새 서명 키를 생성하고 GitHub Actions Secrets에 등록한 뒤 현재 main의 Android 릴리스를 시작합니다. `%LOCALAPPDATA%\TVA-Fit\signing\release.p12`를 별도로 백업하고 비밀번호는 비밀번호 관리자에 보관합니다.

다음 릴리스부터는 어느 PC에서든 versionCode·versionName을 올려 커밋하고 해당 커밋의 `vX.Y.Z` 태그를 push합니다. Actions가 APK 서명을 검증한 후 GitHub Releases에 게시합니다. 0.5.0에서 새 서명의 0.5.1로 넘어갈 때만 앱을 삭제하고 다시 설치해야 합니다. 삭제 전 기기에만 있는 기록을 보관하세요.

JDK 11, Android SDK Platform 35, Build Tools 34.0.0, PowerShell 7을 기준으로 합니다. 기존 패키지명과 서명 키를 유지하고 `android/AndroidManifest.xml`의 versionCode·versionName을 올립니다. `APK_PASS`를 환경 변수에 설정한 뒤 실행합니다.

```powershell
./scripts/build.ps1 -Tools <빌드도구경로> -AndroidJar <android.jar경로> -Key <키스토어경로>
```

상위 폴더에 생성된 `TVA-Fit.apk`와 기존 설치본 호환용 `Ounwan.apk`를 같은 GitHub 정식 릴리스에 첨부합니다. 태그는 versionName에 맞춘 `vX.Y.Z`입니다.

## 웹 이메일 알림

발신 Gmail 계정에서 Google Apps Script 프로젝트를 만들고 `scripts/gmail-notices.gs`의 코드를 등록합니다. 스크립트 속성 `NOTICE_SECRET`에 무작위 비밀 키를 설정하고, 소유자로 실행하며 외부 요청을 받을 수 있는 웹 앱으로 배포합니다. 동일한 키와 웹 앱 실행 URL을 Cloudflare Worker의 `GMAIL_NOTICE_SECRET` 및 `GMAIL_NOTICE_URL` 비밀 변수로 저장합니다. 로컬 서버도 같은 이름의 환경 변수를 읽습니다. Gmail 발신 권한만 승인합니다. 개인 Gmail 계정의 Apps Script 발송 한도는 하루 100명입니다. 웹 Google 로그인은 `openid profile email` 범위를 사용합니다. 최초 주소 확인 시 이메일 수신을 켜고, 이후에는 계정의 수신 설정을 유지합니다. 알림은 5분 주기로 전송하며, 중복 재시도에는 동일한 발송 키를 사용합니다. 실패 로그는 `notice.email`로 확인합니다.
