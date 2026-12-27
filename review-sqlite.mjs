export function sqliteAdapter(db){
 return {
  prepare(sql){return {bind(...args){return {
   async first(){return db.prepare(sql).get(...args)||null},
   async all(){return {results:db.prepare(sql).all(...args)}},
   async run(){return {meta:{changes:db.prepare(sql).run(...args).changes}}},
   statement:sql,args
  }}}},
  async batch(statements){
   db.exec('BEGIN IMMEDIATE')
   try{
    const results=statements.map(s=>db.prepare(s.statement).run(...s.args))
    db.exec('COMMIT')
    return results
   }catch(error){db.exec('ROLLBACK');throw error}
  }
 }
}
