INSERT OR IGNORE INTO review_memberships(room,member,nickname,joined_day)
SELECT room,author,name,date('now','+9 hours','+1 day')
FROM (
 SELECT p.*,ROW_NUMBER() OVER(PARTITION BY p.room,p.author ORDER BY p.id DESC) AS rank
 FROM posts p JOIN groups g ON g.room=p.room
) WHERE rank=1;
