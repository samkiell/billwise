"use client";
import { useCallback, useEffect, useState } from "react";
import { bills } from "../lib/policy";
import type { Store } from "../lib/store";

type Snapshot = ReturnType<Store["snapshot"]>;
const money = (amount: number) => "₦" + (amount / 100).toLocaleString("en-NG");
const sections = ["Overview", "Bills", "Approvals", "Audit log", "Status"] as const;
const names = {intent:"Approval requested",flag:"Notice flagged",ignore:"Notice skipped",approved:"Approved",paid:"Payment recorded",processing:"Payment started",paused:"Agent paused",resumed:"Agent resumed",integration_error:"Integration error"};
export default function Dashboard() {
  const [data,setData] = useState<Snapshot>();
  const [section,setSection] = useState<(typeof sections)[number]>("Overview");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [locked,setLocked] = useState(false);
  const [password,setPassword] = useState("");
  const [filter,setFilter] = useState("");
  const refresh = useCallback(async () => {
    const response = await fetch("/api/demo",{cache:"no-store"});
    if (response.status === 401) {setLocked(true); setData(undefined); return;}
    if (!response.ok) throw new Error("Unable to load Billwise.");
    setLocked(false);
    setData(await response.json());
  },[]);
  useEffect(() => {
    const poll = () => {void refresh().catch(() => setError("Unable to load Billwise."));};
    poll();
    const interval = setInterval(poll,3500);
    return () => clearInterval(interval);
  },[refresh]);
  async function act(action:string,id?:string) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/demo",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action,id,...(action === "login" ? {password} : {})})});
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      if (action === "login") {setPassword(""); await refresh();}
      else setData(payload);
    } catch (problem) {setError(problem instanceof Error ? problem.message : "Action failed.");}
    finally {setBusy(false);}
  }
  const pending = data?.intents.filter(row => row.state === "pending") ?? [];
  const events = data?.events ?? [];
  const visibleEvents = section === "Overview" ? events.slice(0,5) : events.filter(event => (event.kind + " " + event.reason + " " + event.subject).toLowerCase().includes(filter.toLowerCase()));
  return <div className="shell">
    <aside><a className="brand" href="/"><span>▤</span>Billwise</a>
      {!locked && <nav aria-label="Dashboard">{sections.map(item => <button className={section === item ? "selected" : ""} aria-current={section === item ? "page" : undefined} key={item} onClick={() => setSection(item)}>{item}{item === "Approvals" && pending.length > 0 && <small>{pending.length}</small>}</button>)}</nav>}
      <div className="side-foot">Agentware · Life Admin</div>
    </aside>
    <main>
      {locked ? <section className="login"><h1>Sign in to Billwise</h1><form onSubmit={event => {event.preventDefault(); void act("login");}}><label>Owner password<input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required/></label><button className="primary" disabled={busy}>Sign in</button></form>{error && <p role="alert">{error}</p>}</section> : <>
      <header><div><div className="eyebrow">BILL MONITOR</div><h1>{section}</h1></div><div className="controls"><span className={data?.paused ? "pill paused" : "pill"}>{data?.paused ? "Paused" : data ? "Monitoring enabled" : "Connecting"}</span><button disabled={busy || !data} onClick={() => void act(data?.paused ? "resume" : "pause")}>{data?.paused ? "Resume agent" : "Pause agent"}</button></div></header>
      {error && <p className="error" role="alert">{error}</p>}
      {section === "Overview" && <><div className="metrics"><article><p>Tracked bills</p><strong>{bills.length}</strong></article><article><p>Awaiting approval</p><strong>{pending.length}</strong></article><article><p>Flagged notices</p><strong>{events.filter(event => event.kind === "flag").length}</strong></article></div>
        {data?.source === "fixtures" && <section className="demo"><div><h2>Try a sample renewal</h2><p>Send sample notices through the policy. Fixture payments are simulated.</p></div><div className="controls"><button className="primary" disabled={busy || data.paused} onClick={() => void act("renewal")}>Send renewal</button><button disabled={busy || data.paused} onClick={() => void act("traps")}>Send suspicious notices</button></div></section>}</>}
      {(section === "Overview" || section === "Bills") && <section className="panel"><h2>Tracked bills</h2><div className="billgrid">{bills.map(bill => <article className="bill" key={bill.id}><div className="icon" style={{background:bill.color}}>{bill.initials}</div><div><strong>{bill.name}</strong><p>{money(bill.amount)} expected</p></div></article>)}</div></section>}
      {(section === "Overview" || section === "Approvals") && <section className="panel"><h2>{section === "Overview" ? "Pending approvals" : "Approval history"}</h2>{(section === "Overview" ? pending : data?.intents ?? []).map(item => <div className="row" key={item.id}><div><strong>{bills.find(bill => bill.id === item.bill)?.name}</strong><p>{money(item.amount)} · Due {item.due} · {item.channel === "fixture" ? "Simulation" : "Paystack test"}</p></div>{item.state === "pending" ? <div className="controls"><button disabled={busy} onClick={() => void act("reject",item.id)}>Reject</button><button className="primary" disabled={busy || data?.paused} onClick={() => void act("approve",item.id)}>Approve test payment</button></div> : <span className="state">{item.state}</span>}</div>)}{!(section === "Overview" ? pending.length : data?.intents.length) && <p className="empty">No approvals here yet.</p>}</section>}
      {(section === "Overview" || section === "Audit log") && <section className="panel"><div className="panel-head"><h2>{section === "Overview" ? "Recent activity" : "Audit events"}</h2>{section === "Audit log" && <div className="controls"><input aria-label="Filter audit events" placeholder="Filter events" value={filter} onChange={event => setFilter(event.target.value)}/><a href="/api/demo?export=jsonl">Export JSONL</a></div>}</div>{visibleEvents.map(event => <div className="row event" key={event.id}><div><strong>{names[event.kind as keyof typeof names] ?? event.kind}</strong><p>{event.reason.replaceAll("_"," ")}{event.subject ? " · " + event.subject : ""}</p></div><time dateTime={event.at}>{new Date(event.at).toLocaleTimeString("en-NG",{hour:"2-digit",minute:"2-digit"})}</time></div>)}{!visibleEvents.length && <p className="empty">No activity to show.</p>}</section>}
      {section === "Status" && <section className="panel"><h2>Agent health</h2><div className="row"><strong>Inbox source</strong><span>{data?.source === "gmail" ? "Gmail" : "Fixtures"}</span></div><div className="row"><strong>Worker heartbeat</strong><span>{data?.heartbeat ? new Date(data.heartbeat).toLocaleString("en-NG") : "Worker has not checked in"}</span></div><div className="row"><strong>Last successful Gmail poll</strong><span>{data?.lastPoll ? new Date(data.lastPoll).toLocaleString("en-NG") : "No successful poll yet"}</span></div><div className="row"><strong>Queued payments</strong><span>{data?.intents.filter(row => row.state === "approved" || row.state === "processing").length ?? 0}</span></div><div className="row"><strong>Spending caps</strong><span>₦25,000 per bill · ₦60,000 monthly</span></div></section>}
      </>}
    </main>
  </div>;
}
