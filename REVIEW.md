# 일일 운동 상호검증 설계 (v0.2.0)

## 확정 규칙

- 기준 시간대 Asia/Seoul (UTC+9). 일별 제출은 당일 00:00부터 익일 00:00 직전까지, 투표는 제출 시점부터 익일 12:00 직전까지 가능.
- 그룹 가입일 다음 날부터 일별 검증에 포함. 탈퇴도 다음 날부터 적용. 그룹 이동은 다른 그룹을 조회하는 것이며 기존 그룹 탈퇴와 별개. 새 그룹도 다음 날 검증 시작.
- 일별 명단은 해당 날짜의 유효 회원을 기준으로 스냅샷 생성. 대상과 유권자 동일 명단. 제출 시 한 번 확정된 증빙은 수정하지 않음. 유권자는 투표 종료 전 인정/미인정 간 변경 가능.
- 필요한 인정 수 = floor((일별 그룹원 수 - 1) / 2) + 1. 불참도 분모에 포함. 혼자 있는 그룹은 인정 불가.
- 마감 전 상태값은 잠정값이며 화면에 잠정/마감 대기를 표시. 한국 시간 익일 정오에 최종 상태를 저장. 스케줄러 지연 시 해당 날짜 조회에서 즉시 확정.
- 기존 그룹 글 작성자는 마이그레이션으로 등록하고, 가입 당시 기록이 없었던 기존 그룹원은 업데이트 후 첫 접속에서 등록. 브라우저/설치의 임의 토큰으로 본인을 식별하므로 다중 기기 또는 재설치를 통한 중복 계정 방지는 추후 계정 인증이 필요함.
- 근거는 JPG, PNG 또는 PDF. 소명에는 1~500자 텍스트와 근거가 모두 필수. 일반 운동 인증도 근거가 필수. 일별 검증 패널과 기존 소셜 사진 피드는 분리되어 있음.

## 상태와 색상

| 상태 | 화면 명칭 | 색상 | 전경 / 배경 |
| --- | --- | --- | --- |
| 운동 완료_인정 | 운동 인정 | 녹색 | #166534 / #DCFCE7 |
| 운동 완료_미인정 | 운동 미인정 | 주황색 | #92400E / #FEF3C7 |
| 운동 미수행_미인정 | 미수행 미인정 | 적색 | #991B1B / #FEE2E2 |
| 운동 미수행_인정 | 소명 인정 (면제) | 청색 | #1E40AF / #DBEAFE |

## 데이터 모델

- review_memberships — 그룹 토큰, 해시된 회원 ID, 닉네임, 적용 시작 및 종료 날짜. 기간으로 가입/탈퇴 이력 관리.
- review_days — 그룹·날짜별 제출·투표 마감 시각.
- review_records — 그룹·날짜·회원별 스냅샷. 제출 유형(workout/excuse/null), 사유, 증빙, 제출 시각, 유권자 수, 필요 인정 수, 확정 상태 및 확정 시각.
- review_votes — (그룹, 날짜, 대상, 투표자) 복합 PK. 해당 날짜의 두 스냅샷을 참조하며 자기 투표 금지. 인정/미인정과 최종 투표 시각 저장.
- 그룹 토큰은 기존 groups.room에 연결. 기존 posts/hearts 테이블과 인증 투표는 별도.

## API

기존 POST /api JSON에 추가한 action. 모든 요청에는 room(그룹 내부 토큰), token(개인 기기 토큰)이 들어감. 모든 일별 API에 day(YYYY-MM-DD, 한국 시간)를 함께 전달.

| Action | 추가 입력 | 성공 응답 |
| --- | --- | --- |
| reviewMembership | 없음 | membership(등록·탈퇴 날짜), today |
| reviewEnroll | code, nickname | effectiveDay (기존 사용자는 자동 등록) |
| reviewLeave | 없음 | effectiveDay |
| reviewDaily | day | phase, records, 마감 시각 |
| reviewSubmit | day, kind, reason, evidence | reviewDaily와 같은 응답 |
| reviewVote | day, subject(회원 해시), decision(approve/reject) | reviewDaily와 같은 응답 |

evidence는 MIME이 제한된 base64 데이터 URL. 잘못된 제출/자기 투표는 400, 회원/일별 명단 외 요청은 403, 이미 제출되었거나 마감된 요청은 409. 기록마다 본인 여부, 필요 인정 수, 인정/미인정 수, 내 투표, status, final 반환.

## 검증

node review.test.mjs — 과반 경계, 자기 투표 금지, 가입/탈퇴, 재투표, 양쪽 제출 유형, 미제출, 마감, 네 가지 최종 상태, 다음 날짜 명단, 스케줄러를 메모리 DB에서 검증.
node test.mjs — 기존 하트와 그룹 데이터 기능 회귀 검사.

## 월별 API (v0.3.1)

| Action | 추가 입력 | 응답 |
| --- | --- | --- |
| reviewMonth | month (YYYY-MM), room, token | month, today, minMonth, maxMonth, members |

members에는 member, nickname, mine, days(일별 날짜, 마감 여부, 최종 상태, 제출 유형)와 eligibleDays, finalizedDays, pendingDays, workoutApproved, workoutRejected, excused, missed, rate 값이 포함됩니다. rate는 마감된 검증 대상일 중 운동 인정일의 비율(정수 %)이며 마감일이 없으면 null입니다. 소명 인정은 운동 수행 분자에 포함되지 않습니다. 검증 중인 날짜는 분모에서 제외합니다. 월별 조회 역시 조회자가 일별 명단에 포함된 날짜에 한해 다른 그룹원의 상태를 반환합니다. 조회 중 미생성 과거 일별 스냅샷을 생성하고 이미 마감된 날짜를 확정합니다. 증빙 파일과 사유는 월별 응답에 포함하지 않습니다.
