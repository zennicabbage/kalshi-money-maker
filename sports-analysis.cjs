const MONTHS = {JAN:"01",FEB:"02",MAR:"03",APR:"04",MAY:"05",JUN:"06",JUL:"07",AUG:"08",SEP:"09",OCT:"10",NOV:"11",DEC:"12"};
const LEAGUES = {
  NBA:["basketball","nba"], WNBA:["basketball","wnba"], NFL:["football","nfl"],
  NHL:["hockey","nhl"], "College Basketball":["basketball","mens-college-basketball"],
  NCAAW:["basketball","womens-college-basketball"], "College Football":["football","college-football"]
};
const cache = new Map();
function dateFromTicker(ticker) {
  const m = String(ticker || "").match(/-(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})/i);
  if (!m) return new Date().toISOString().slice(0,10).replace(/-/g,"");
  return "20" + m[1] + MONTHS[m[2].toUpperCase()] + m[3];
}
function records(competitor) {
  const list = competitor.records || [];
  const find = key => list.find(r => String(r.type || r.name || "").toLowerCase().includes(key));
  const total = find("total") || list[0];
  const last = find("last") || find("10");
  const parse = r => {
    if (!r) return null;
    const m = String(r.summary || "").match(/(\d+)\s*-\s*(\d+)/);
    return m ? Number(m[1]) / Math.max(1, Number(m[1]) + Number(m[2])) : null;
  };
  return {season:parse(total), recent:parse(last)};
}
function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g," ").replace(/\b(the|at|vs|versus)\b/g," ").replace(/\s+/g," ").trim(); }
function sameTeam(a,b) {
  const x=norm(a), y=norm(b);
  if (!x || !y) return false;
  if (x===y || x.includes(y) || y.includes(x)) return true;
  // Match on the distinctive final team-name word, not shared city/state words.
  const lastX=x.split(" ").filter(Boolean).at(-1);
  const lastY=y.split(" ").filter(Boolean).at(-1);
  return Boolean(lastX && lastY && lastX.length>=4 && lastX===lastY);
}
function sigmoid(x) { return 1/(1+Math.exp(-x)); }
async function scoreboard(sport,date) {
  const league=LEAGUES[sport];
  if (!league) return [];
  const key=sport+":"+date;
  if (cache.has(key) && Date.now()-cache.get(key).at<5*60*1000) return cache.get(key).events;
  const url="https://site.api.espn.com/apis/site/v2/sports/"+league[0]+"/"+league[1]+"/scoreboard?dates="+date;
  const response=await fetch(url,{signal:AbortSignal.timeout(10000),headers:{"Accept":"application/json"}});
  if (!response.ok) throw new Error("Sports data provider returned "+response.status);
  const data=await response.json();
  const events=data.events || [];
  cache.set(key,{at:Date.now(),events});
  return events;
}
function estimateFor(item, events) {
  if (/\b(over|under|points?|rebounds?|assists?|threes?|three pointers?|yards?|touchdowns?|goals?|shots?|strikeouts?|sets?|spread|handicap|margin|total)\b/i.test(String(item.title||"")+" "+String(item.selection||""))) return null;
  const title=item.eventTitle || item.matchup || "";
  const teams=title.split(/\s+(?:at|vs\.?|versus)\s+/i);
  if (teams.length<2) return null;
  for (const event of events) {
    const comp=event.competitions?.[0];
    const competitors=comp?.competitors || [];
    if (competitors.length!==2) continue;
    const home=competitors.find(c=>c.homeAway==="home") || competitors[0];
    const away=competitors.find(c=>c.homeAway==="away") || competitors[1];
    const a=competitors.find(c=>sameTeam(c.team?.displayName,teams[0]) || sameTeam(c.team?.shortDisplayName,teams[0]) || sameTeam(c.team?.name,teams[0]));
    const b=competitors.find(c=>sameTeam(c.team?.displayName,teams[1]) || sameTeam(c.team?.shortDisplayName,teams[1]) || sameTeam(c.team?.name,teams[1]));
    if (!a || !b || a===b) continue;
    const ra=records(a), rb=records(b);
    if (ra.season===null || rb.season===null) continue;
    const strengthA=0.7*ra.season+0.3*(ra.recent ?? ra.season);
    const strengthB=0.7*rb.season+0.3*(rb.recent ?? rb.season);
    const homeEdge=a===home ? 0.12 : a===away ? -0.12 : 0;
    const pA=Math.max(0.05,Math.min(0.95,sigmoid(3.2*(strengthA-strengthB)+homeEdge)));
    const selection=norm(item.selection || item.displaySelection || "");
    const yesSelection=norm(item.yesSelection || "");
    const teamA=norm(a.team?.displayName), teamB=norm(b.team?.displayName);
    const matches=(text,team)=>Boolean(text && team && (
      text===team || (team.length>=4 && text.includes(team)) ||
      (text.length>=4 && team.includes(text))
    ));
    const directA=matches(selection,teamA), directB=matches(selection,teamB);
    let selected=null;
    if (directA !== directB) selected=directA ? a : b;
    if (!selected) {
      const yesA=matches(yesSelection,teamA), yesB=matches(yesSelection,teamB);
      if (yesA !== yesB) {
        const yesTeam=yesA ? a : b;
        selected=String(item.side || "YES").toUpperCase()==="NO"
          ? (yesTeam===a ? b : a) : yesTeam;
      }
    }
    if (!selected) return null;
    const selectedP=selected===a ? pA : 1-pA;
    const selectedTeam=selected.team?.displayName || "";
    return {
      probability:Math.round(selectedP*1000)/10,
      opponent:selectedTeam===a.team.displayName?b.team.displayName:a.team.displayName,
      selectedTeam,
      source:"ESPN team records + recent form",
      seasonRecordA:ra.season, seasonRecordB:rb.season,
      recentRecordA:ra.recent, recentRecordB:rb.recent,
      homeTeam:home.team?.displayName || "",
      note:"Experimental team-strength estimate. Not an injury-adjusted forecast."
    };
  }
  return null;
}
module.exports=function installSportsAnalysis(app) {
  app.post("/api/analysis/markets",async(req,res)=>{
    const items=Array.isArray(req.body?.markets)?req.body.markets.slice(0,100):[];
    const groups=new Map();
    for(const item of items) {
      const ticker=String(item.ticker||"");
      const league=String(item.league||item.sport||"");
      if(!LEAGUES[league] || !ticker) continue;
      const date=dateFromTicker(ticker), key=league+":"+date;
      if(!groups.has(key)) groups.set(key,{league,date,items:[]});
      groups.get(key).items.push(item);
    }
    const results={};
    for(const [key,group] of groups) {
      try {
        const events=await scoreboard(group.league,group.date);
        for(const item of group.items) {
          const estimate=estimateFor(item,events);
          if(estimate) results[item.ticker+"|"+String(item.side||"")]=estimate;
        }
      } catch(error) {
        console.warn("[Sports analysis]",key,error.message);
      }
    }
    res.set("Cache-Control","no-store");
    res.json({source:"ESPN public scoreboard and team records",model:"team-record-v1",analyzed:Object.keys(results).length,requested:items.length,estimates:results,limitations:["Only team-vs-team moneyline selections with a matched ESPN event and records are estimated.","Player props, tennis, unavailable records and ambiguous matchups are not assigned independent probabilities.","Injuries, lineup changes, rest and weather are not included in this experimental baseline."]});
  });
};
