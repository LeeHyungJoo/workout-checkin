// Deploy as a web app, executing as the owner. Set NOTICE_SECRET in Script Properties.
const SUBJECTS = {
  workout: '그룹원의 운동 기록이 도착했습니다.',
  excuse: '그룹원의 쉬는 날 소명이 도착했습니다.',
  '운동 완료_인정': '운동 인증이 완료되었습니다.',
  '운동 완료_미인정': '운동 기록이 인증되지 않았습니다.',
  '운동 미수행_인정': '쉬는 날 소명이 인정되었습니다.',
  '운동 미수행_미인정': '쉬는 날 소명이 인정되지 않았습니다.'
};

function doPost(e) {
  const reply = code => ContentService.createTextOutput(JSON.stringify({ok: code === 'ok', code}))
    .setMimeType(ContentService.MimeType.JSON);
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty('NOTICE_SECRET');
  let message;
  try {
    message = JSON.parse(e.postData.contents);
  } catch (_) {
    return reply('invalid');
  }
  if (!secret || !message || message.secret !== secret) return reply('unauthorized');
  if (!/^[a-f0-9]{32}$/.test(message.id) || typeof message.to !== 'string' ||
      !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(message.to) ||
      !Object.prototype.hasOwnProperty.call(SUBJECTS, message.kind)) return reply('invalid');
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return reply('retry');
  try {
    const now = Date.now();
    const key = 'sent_' + message.id;
    if (props.getProperty(key)) return reply('ok');
    if (MailApp.getRemainingDailyQuota() < 1) return reply('retry');
    const stored = props.getProperties();
    for (const name of Object.keys(stored)) {
      if (name.startsWith('sent_') && now - Number(stored[name]) > 48 * 3600000) props.deleteProperty(name);
    }
    const subject = SUBJECTS[message.kind];
    MailApp.sendEmail(message.to, '[TVA-Fit] ' + subject,
      subject + '\n\nTVA-Fit 알림함에서 확인하세요.\nhttps://ounwan-workout.prism9411.workers.dev/\n\n이메일 알림은 웹 설정에서 끌 수 있습니다.',
      {name: 'TVA-Fit'});
    props.setProperty(key, String(now));
    return reply('ok');
  } catch (_) {
    return reply('retry');
  } finally {
    lock.releaseLock();
  }
}
