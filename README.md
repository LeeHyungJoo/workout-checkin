# TVA-Fit

혼자 운동할 때는 개인 기록을 남기고, 친구와 함께할 때는 그룹에서 운동을 인증하는 웹·Android 앱입니다. 그룹원은 서로의 운동 사진과 쉬는 날 소명을 확인하고 투표할 수 있습니다.

**[웹에서 시작하기](https://ounwan-workout.prism9411.workers.dev/)** · **[Android APK 다운로드](https://github.com/LeeHyungJoo/workout-checkin/releases/latest/download/TVA-Fit.apk)**

## 사용하기

Google 계정으로 로그인하면 바로 개인 운동을 기록할 수 있습니다. 친구와 함께하려면 **그룹**에서 그룹을 만들거나 6자리 초대 코드로 가입을 신청하세요. 그룹을 만들거나 그룹장이 가입을 승인하면 바로 피드를 볼 수 있습니다. 다음 날부터 그룹 검증에 참여하며, 운동 사진은 한국 시간 오전 4시부터 촬영하고 오전 5시부터 제출할 수 있습니다.

[사용자 매뉴얼](docs/USER-GUIDE.md) · [운동·소명 판정 기준](docs/REVIEW.md)

## 로컬에서 실행하기

Node.js 24.2 이상에서 저장소 루트 기준으로 실행합니다.

```sh
node app/server.mjs
```

브라우저에서 [localhost:3210](http://localhost:3210/)을 여세요. Windows에서는 `start.cmd`로 서버와 브라우저를 함께 실행할 수 있습니다.

웹 소스는 [app/](app/), Android 소스는 [android/](android/)에 있습니다. 테스트와 배포 방법은 [개발자 안내](docs/DEVELOPMENT.md)를 참고하세요.
