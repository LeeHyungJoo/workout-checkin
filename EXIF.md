# 원본 EXIF 촬영 시각 인증 (v0.3.2)

## 기존 구조 분석

- index.html의 일일 상호검증 폼은 사용자가 선택한 이미지를 canvas에서 최대 1280px로 리사이징하고 JPEG로 압축한 뒤 reviewSubmit API에 전달했습니다. 압축된 파일에는 원본 EXIF가 남지 않습니다.
- worker.mjs(Cloudflare Workers)와 server.mjs(로컬 Node)는 JSON 본문을 1.5MB로 제한하고 review.mjs의 리뷰 로직을 호출합니다. review_records에는 기존 압축 증빙만 저장됩니다.
- 일반 그룹 사진 공유 및 개인 일지와 소명(면제) 증빙은 독립된 기능이며 운동 수행 인정의 대상인 운동 인증 제출에만 촬영 시각 검증을 적용합니다.

## 변경 파일 및 라이브러리

- photo-auth.mjs: 촬영 시간 추출, 시간대 정규화, 엄격한 경계 검증, multipart 원본 입력 및 동일한 브라우저 파서 제공.
- exifr-vendor.mjs: exifr 7.1.3 full build(MIT, EXIF-LICENSE.txt). JPEG, HEIC/HEIF, PNG의 EXIF 지원. DateTimeOriginal, OffsetTimeOriginal, SubSecTimeOriginal, TimeZoneOffset만 선택해 값 자동 변환을 끄고 읽습니다.
- index.html: 파일 선택 즉시 원본 메타데이터 추출과 서버 시각 조회, 미리보기, 촬영 시간·가능 여부·불가 사유 표시. HEIC을 기본 브라우저가 디코딩하지 못하면 heic2any 0.0.4(MIT)를 고정 CDN URL과 SHA-384 SRI로 불러와 브라우저 내부에서 JPEG로 변환합니다. 원본 EXIF는 변환 전 읽습니다.
- worker.mjs / server.mjs: GET /api/time (서버 시각 밀리초), GET /photo-check.js (동일 EXIF 파서), POST /api의 multipart 운동 인증 처리. 요청 수신 시각을 원본 검증에 전달합니다.
- review.mjs: 일별 운동 제출 시 서버에서 원본 바이트를 직접 파싱하여 최종 인증 가능 여부를 결정합니다. JSON 방식의 운동 인증에는 원본이 없으므로 인증이 거부됩니다.
- migration-photo.sql: review_records에 captured_at, capture_timezone, capture_offset_source, capture_format을 추가. 원본은 검증 후 폐기하고 압축 증빙과 촬영 결과만 DB에 저장합니다. 기존 인증 데이터에는 촬영 시간 값이 없습니다.

## 확정된 정책

- 사용자가 확인한 정책에 따라 DateTimeOriginal 누락 또는 잘못된 EXIF는 운동 인증 불가입니다. 스크린샷, EXIF를 지운 편집본도 같은 정책을 적용합니다.
- capture <= server_received_at 그리고 server_received_at - capture < 6시간인 경우에만 허용합니다. 촬영 시각이 미래이거나 정확히 6시간 이상이면 거부합니다. 날짜가 바뀌어도 동일한 시간 차이 기준입니다.
- OffsetTimeOriginal 또는 촬영 시각에 포함된 시간대가 있다면 UTC로 변환합니다. 구형 EXIF TimeZoneOffset도 사용합니다. 시간대 정보가 없으면 KST(+09:00)를 적용하며 파일 수정 시각을 사용하지 않습니다.
- 원본 JPEG/HEIC/PNG는 최대 20MB(정확히 20MiB), 압축 JPEG 증빙은 1.2MB 이내. PDF는 소명용으로 기존 890KB 이하 정책을 유지합니다.
- 클라이언트 사전 확인은 서버 시각을 쓰며, 제출 시 다시 서버가 수신 시각으로 검증합니다. 사용자가 선택한 원본과 압축 증빙을 함께 보내되 원본은 영구 저장하지 않습니다. 엄격한 사진 위변조·원본과 파생 이미지의 픽셀 비교는 구현 범위 바깥입니다.
- Android는 기존 문서 선택기를 사용하고 iOS는 기존 모바일 HTTPS 웹 화면에서 같은 흐름을 사용합니다. 별도의 iOS 네이티브 설치 파일은 포함하지 않습니다.

## 새로고침

홈, 그룹, 검증, 캘린더에서 스크롤 최상단을 아래로 당겼다가 놓으면 현재 화면 데이터만 다시 조회합니다. 폼의 입력 내용은 유지하고 로딩 상태를 표시합니다.

## 테스트

node photo-auth.test.mjs — 0/1/5:59:59시간 허용, 6시간/초과/미래 거부, 자정 경과, 시간대·KST·소수 초, 올바르지 않은 날짜 및 시간대, EXIF 누락, 멀티파트.
node review.test.mjs — 서버 원본 누락·오래된 사진·미래 사진 거부, 승인 및 캘린더 회귀.
node test.mjs — 기존 그룹/응원 API 회귀.

공식 exifr 공개 테스트 이미지(HEIC iPhone, Android 계열 JPEG, EXIF PNG 및 EXIF 없는 JPEG)로 브라우저와 서버 파서의 일치 여부를 추가 검증했습니다. 실제 기기 사진 선택 및 HEIC 변환은 기기별 테스트가 필요합니다.
