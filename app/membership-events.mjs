// A cursor changes after a committed membership action. An old cursor also
// detects a notification that arrived between two long-poll requests.
export class MembershipEvents{
  constructor(){this.channels=new Map()}
  channel(member){
    let channel=this.channels.get(member)
    if(!channel){
      channel={cursor:crypto.randomUUID(),waiters:new Set()}
      this.channels.set(member,channel)
    }
    return channel
  }
  publish(member){
    const channel=this.channel(member)
    channel.cursor=crypto.randomUUID()
    for(const wake of channel.waiters)wake()
  }
  async watch(member,cursor){
    const channel=this.channel(member)
    if(cursor===channel.cursor)await new Promise(resolve=>{
      const wake=()=>{clearTimeout(timer);channel.waiters.delete(wake);resolve()}
      const timer=setTimeout(wake,25000)
      channel.waiters.add(wake)
    })
    return {cursor:channel.cursor}
  }
}

// Cloudflare routes every connection for one account to the same instance.
export class MembershipChannel{
  constructor(){this.events=new MembershipEvents()}
  async fetch(request){
    if(request.method==='POST'){this.events.publish('self');return new Response(null,{status:204})}
    return Response.json(await this.events.watch('self',new URL(request.url).searchParams.get('cursor')))
  }
}
function stub(env,member){
  return env.MEMBERSHIP_CHANNEL.get(env.MEMBERSHIP_CHANNEL.idFromName(member))
}
export async function notifyMembership(env,member){
  await stub(env,member).fetch('https://events/change',{method:'POST'})
}
export async function watchMembership(env,member,cursor){
  const response=await stub(env,member).fetch('https://events/watch?cursor='+encodeURIComponent(cursor||''))
  return response.json()
}
