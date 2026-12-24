import { Router, type IRouter, type Request, type Response } from "express";
import crypto from "crypto";

const router: IRouter = Router();

// ── In-memory session store ──
const SESSIONS = new Set<string>();
const SESSION_COOKIE = "ab_admin_tok";
const COOKIE_MAX_AGE = 60 * 60 * 24; // 24 hours

function getPassword(): string {
  return process.env.ADMIN_PASSWORD ?? "admin";
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  return Object.fromEntries(
    cookieHeader.split(";").map(c => {
      const idx = c.indexOf("=");
      return idx < 0 ? [c.trim(), ""] : [c.slice(0, idx).trim(), c.slice(idx + 1).trim()];
    })
  );
}

function isAuthed(req: Request): boolean {
  const cookies = parseCookies(req.headers.cookie);
  const tok = cookies[SESSION_COOKIE];
  return !!tok && SESSIONS.has(tok);
}

function setSessionCookie(res: Response, token: string) {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`
  );
}

function clearSessionCookie(res: Response) {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
}

function renderAdmin(req: Request, res: Response) {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (!isAuthed(req)) {
    res.send(LOGIN_HTML());
    return;
  }
  res.send(PANEL_HTML);
}

// Public-root aliases make the panel work from the Railway domain directly.
router.get("/", renderAdmin);
router.get("/admin", renderAdmin);

router.get("/admin.webmanifest", (_req, res) => {
  res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
  res.send(JSON.stringify({
    name: "AnneBella Sms Panel",
    short_name: "AnneBella",
    description: "AnneBella SMS admin control panel",
    start_url: "/admin",
    scope: "/",
    display: "standalone",
    background_color: "#020910",
    theme_color: "#061530",
    icons: [
      { src: "/admin-logo.svg", sizes: "any", type: "image/svg+xml", purpose: "any maskable" },
    ],
  }));
});

router.get("/admin-logo.svg", (_req, res) => {
  res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
  res.send(ADMIN_LOGO_SVG);
});

router.get("/admin-sw.js", (_req, res) => {
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.send(`
self.addEventListener("install", event => self.skipWaiting());
self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.map(key => caches.delete(key))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.matchAll({ type: "window" }))
      .then(clients => clients.forEach(client => client.navigate(client.url)))
  );
});
`);
});

// ── POST /admin/login ──
router.post("/admin/login", (req, res) => {
  const password = (req.body?.password ?? "").toString().trim();
  if (password !== getPassword()) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(LOGIN_HTML("❌ Galat password — dobara try karo"));
    return;
  }
  const token = crypto.randomBytes(32).toString("hex");
  SESSIONS.add(token);
  setSessionCookie(res, token);
  res.redirect("/admin");
});

// ── GET /admin/logout ──
router.get("/admin/logout", (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  const tok = cookies[SESSION_COOKIE];
  if (tok) SESSIONS.delete(tok);
  clearSessionCookie(res);
  res.redirect("/admin");
});

export default router;

const ADMIN_LOGO_SVG = /* svg */`<svg viewBox="0 0 192 192" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="bg" cx="40%" cy="30%" r="70%">
      <stop offset="0%" stop-color="#0d2a52"/>
      <stop offset="55%" stop-color="#061530"/>
      <stop offset="100%" stop-color="#040d1f"/>
    </radialGradient>
    <linearGradient id="tl" x1="34" y1="40" x2="90" y2="152" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#5bb8ff"/>
      <stop offset="100%" stop-color="#c8eaff"/>
    </linearGradient>
    <linearGradient id="tr" x1="158" y1="40" x2="102" y2="152" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1a6ecf"/>
      <stop offset="100%" stop-color="#6ab4f5"/>
    </linearGradient>
  </defs>
  <circle cx="96" cy="96" r="92" fill="url(#bg)" stroke="rgba(80,160,255,0.55)" stroke-width="4"/>
  <path d="M38 38 L66 38 L99 148 L84 160 Z" fill="url(#tl)"/>
  <path d="M50 38 L66 38 L99 148 L90 148 Z" fill="#2a8fff" opacity="0.6"/>
  <path d="M154 38 L126 38 L93 148 L108 160 Z" fill="url(#tr)"/>
  <path d="M142 38 L126 38 L93 148 L102 148 Z" fill="#1558b0" opacity="0.5"/>
  <path d="M44 38 L56 38 L88 140 L78 148 Z" fill="white" opacity="0.15"/>
</svg>`;

// ══════════════════════════════════════════════════
//  LOGIN PAGE
// ══════════════════════════════════════════════════
function LOGIN_HTML(error = "") {
  return /* html */`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
<meta name="theme-color" content="#07090F"/>
<title>AnneBella — Admin Login</title>
<link rel="manifest" href="/admin.webmanifest"/>
<link rel="icon" href="/admin-logo.svg" type="image/svg+xml"/>
<link rel="apple-touch-icon" href="/admin-logo.svg"/>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin/>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Space+Grotesk:wght@600;700&display=swap" rel="stylesheet"/>
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{
  color-scheme:dark;
  --bg:#07090F;--surface:#0D111A;--elevated:#131926;--input:#090D16;
  --line:rgba(148,163,184,.16);--line-strong:rgba(148,163,184,.26);
  --text:#F1F5F9;--dim:#94A3B8;--muted:#64748B;
  --emerald:#10B981;--emerald-bright:#34D399;--sky:#38BDF8;--red:#FB7185;
  --font-display:"Space Grotesk",system-ui,sans-serif;
  --font-body:"Plus Jakarta Sans",system-ui,sans-serif;
  --font-mono:"JetBrains Mono",ui-monospace,monospace;
}
html,body{min-height:100dvh;overflow-x:hidden;overflow-y:auto;color-scheme:dark}
body{
  font-family:var(--font-body);
  background:
    radial-gradient(circle at 22px 22px,rgba(148,163,184,.055) 1px,transparent 1.2px) 0 0/28px 28px,
    radial-gradient(ellipse 75% 440px at 50% -140px,rgba(16,185,129,.19),transparent 70%),
    radial-gradient(ellipse 55% 340px at 85% 88%,rgba(56,189,248,.12),transparent 70%),
    var(--bg);
  color:var(--text);
  display:flex;flex-direction:column;align-items:center;justify-content:center;
  min-height:100dvh;padding:max(16px,env(safe-area-inset-top)) 14px max(16px,env(safe-area-inset-bottom));position:relative;
  -webkit-font-smoothing:antialiased;overflow-x:hidden;
}
.aurora-bg{position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden}
.aurora-bg::before,.aurora-bg::after{content:"";position:absolute;border-radius:50%;filter:blur(90px);opacity:.4;will-change:transform}
.aurora-bg::before{width:460px;height:460px;top:-160px;left:12%;background:radial-gradient(circle,rgba(16,185,129,.42),transparent 70%);animation:auroraDriftA 18s ease-in-out infinite alternate}
.aurora-bg::after{width:420px;height:420px;bottom:-150px;right:8%;background:radial-gradient(circle,rgba(56,189,248,.34),transparent 70%);animation:auroraDriftB 22s ease-in-out infinite alternate}
@keyframes auroraDriftA{0%{transform:translate3d(0,0,0) scale(1)}100%{transform:translate3d(48px,36px,0) scale(1.12)}}
@keyframes auroraDriftB{0%{transform:translate3d(0,0,0) scale(1)}100%{transform:translate3d(-52px,-34px,0) scale(1.08)}}
.sec-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-family:var(--font-mono);font-size:10.5px;font-weight:600;color:var(--emerald-bright);background:rgba(16,185,129,.1);border:1px solid rgba(52,211,153,.28);margin-top:4px;letter-spacing:.04em}
.sec-pill svg{width:12px;height:12px;stroke:currentColor;stroke-width:2;fill:none;stroke-linecap:round;stroke-linejoin:round}
canvas{position:fixed;inset:0;z-index:0;pointer-events:none;opacity:.14}
.login-wrap{
  position:relative;z-index:10;
  width:min(410px,100%);
  animation:pop-in 320ms cubic-bezier(.22,1,.36,1) both;
}
@keyframes pop-in{from{opacity:0;transform:translateY(14px) scale(.98)}to{opacity:1;transform:none}}
.logo-area{display:flex;flex-direction:column;align-items:center;margin-bottom:24px;gap:10px;text-align:center}
.logo-hex{
  width:58px;height:58px;border-radius:16px;
  background:linear-gradient(145deg,#13222e,#0a1019);
  border:1px solid rgba(52,211,153,.38);
  display:flex;align-items:center;justify-content:center;
  box-shadow:0 10px 30px rgba(0,0,0,.45),0 0 28px rgba(16,185,129,.18);
}
.logo-mark{width:30px;height:24px}
.logo-title{
  font-family:var(--font-display);font-size:1.4rem;font-weight:700;
  letter-spacing:-0.025em;color:var(--text);
}
.logo-sub{font-size:13px;color:var(--dim);font-weight:500}
.card{
  background:linear-gradient(180deg,rgba(19,25,38,.78),rgba(13,17,26,.9));
  backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);
  border:1px solid rgba(148,163,184,.2);border-radius:20px;
  padding:28px 24px;position:relative;overflow:hidden;
  box-shadow:0 28px 70px rgba(0,0,0,.62),inset 0 1px 0 rgba(255,255,255,.08);
}
.card::before{
  content:'';position:absolute;top:0;left:18%;right:18%;height:1px;
  background:linear-gradient(90deg,transparent,var(--emerald-bright),transparent);
  opacity:.75;
}
.card-title{
  display:flex;align-items:center;justify-content:center;gap:8px;
  font-family:var(--font-display);font-size:.95rem;font-weight:600;
  color:var(--text);margin-bottom:20px;
}
.card-title svg{width:17px;height:17px;stroke:var(--emerald-bright);stroke-width:1.8;fill:none;stroke-linecap:round;stroke-linejoin:round}
label{display:block;font-size:12px;font-weight:600;color:var(--dim);margin-bottom:7px}
.input-wrap{position:relative;margin-bottom:18px}
.input-wrap input{
  width:100%;min-height:48px;background:var(--input);border:1px solid var(--line-strong);
  border-radius:12px;color:var(--text);font-family:var(--font-mono);
  font-size:16px;padding:12px 48px 12px 14px;outline:none;
  transition:border-color 150ms ease,box-shadow 150ms ease;letter-spacing:.08em;
}
.input-wrap input:focus-visible,.input-wrap input:focus{
  border-color:var(--emerald-bright);box-shadow:0 0 0 3px rgba(16,185,129,.18);
}
.eye-btn{
  position:absolute;right:4px;top:50%;transform:translateY(-50%);
  width:40px;height:40px;display:grid;place-items:center;
  background:transparent;border:none;border-radius:9px;cursor:pointer;
  color:var(--dim);transition:color 140ms ease,background-color 140ms ease;
}
.eye-btn:hover{color:var(--emerald-bright);background:rgba(148,163,184,.08)}
.eye-btn:focus-visible{outline:2px solid var(--emerald-bright);outline-offset:1px}
.eye-btn svg{width:18px;height:18px;stroke:currentColor;stroke-width:1.8;fill:none;stroke-linecap:round;stroke-linejoin:round;display:block}
.error-msg{
  display:flex;align-items:center;gap:8px;
  background:rgba(244,63,94,.12);border:1px solid rgba(244,63,94,.36);
  border-radius:10px;padding:10px 12px;margin-bottom:16px;
  font-size:13px;color:var(--red);font-weight:500;
}
.error-msg svg{width:16px;height:16px;stroke:var(--red);stroke-width:2;fill:none;stroke-linecap:round;stroke-linejoin:round;flex-shrink:0}
.btn-login{
  width:100%;min-height:48px;padding:12px 16px;border-radius:12px;cursor:pointer;
  font-family:var(--font-body);font-size:14.5px;font-weight:700;
  background:linear-gradient(180deg,#16C48A 0%,#0EA472 100%);
  border:1px solid rgba(52,211,153,.85);color:#031911;
  box-shadow:0 10px 24px rgba(16,185,129,.26),inset 0 1px 0 rgba(255,255,255,.28);
  transition:background-color 150ms ease,box-shadow 150ms ease,transform 120ms ease;
  touch-action:manipulation;
}
.btn-login:hover{background:linear-gradient(180deg,#22D397 0%,#10B981 100%);box-shadow:0 12px 28px rgba(16,185,129,.35)}
.btn-login:active{transform:scale(.985)}
.btn-login:focus-visible{outline:2px solid #F1F5F9;outline-offset:2px}
.footer-note{text-align:center;margin-top:18px;font-size:12px;color:var(--muted)}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important}canvas,.aurora-bg{display:none!important}}
</style>
</head>
<body>
<div class="aurora-bg" aria-hidden="true"></div>
<canvas id="c" aria-hidden="true"></canvas>

<div class="login-wrap">
  <div class="logo-area">
    <div class="logo-hex">
      <svg class="logo-mark" viewBox="0 0 90 72" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <linearGradient id="ab-login-tl" x1="0" y1="0" x2="45" y2="72" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#34D399"/><stop offset="100%" stop-color="#A7F3D0"/></linearGradient>
          <linearGradient id="ab-login-tr" x1="90" y1="0" x2="45" y2="72" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#0EA5E9"/><stop offset="100%" stop-color="#7DD3FC"/></linearGradient>
        </defs>
        <path d="M2 2 L26 2 L47 62 L36 72 Z" fill="url(#ab-login-tl)"/>
        <path d="M12 2 L26 2 L47 62 L40 62 Z" fill="#10B981" opacity=".55"/>
        <path d="M88 2 L64 2 L43 62 L54 72 Z" fill="url(#ab-login-tr)"/>
        <path d="M78 2 L64 2 L43 62 L50 62 Z" fill="#0284C7" opacity=".45"/>
        <path d="M6 2 L16 2 L37 58 L30 62 Z" fill="white" opacity=".16"/>
      </svg>
    </div>
    <h1 class="logo-title">AnneBella Panel</h1>
    <div class="logo-sub">Admin Control Centre</div>
    <span class="sec-pill"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>TLS Encrypted · Session Auth</span>
  </div>

  <div class="card">
    <div class="card-title">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
      <span>Sign in to Console</span>
    </div>
    ${error ? `<div class="error-msg" role="alert"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg><span>${error}</span></div>` : ""}
    <form method="POST" action="/admin/login" autocomplete="off">
      <div>
        <label for="pw">Admin Password</label>
        <div class="input-wrap">
          <input id="pw" name="password" type="password" placeholder="Enter password…" autocomplete="current-password" required/>
          <button type="button" class="eye-btn" onclick="togglePw()" title="Show or hide password" aria-label="Show or hide password">
            <svg id="eye-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
          </button>
        </div>
      </div>
      <button class="btn-login" type="submit">Enter Panel</button>
    </form>
  </div>
  <div class="footer-note">AnneBella SMS Suite · Protected Admin Access</div>
</div>

<script>
function togglePw(){
  const inp=document.getElementById('pw');
  const ico=document.getElementById('eye-icon');
  if(inp.type==='password'){
    inp.type='text';
    ico.innerHTML='<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/>';
  } else {
    inp.type='password';
    ico.innerHTML='<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>';
  }
}

(function(){
  if(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const cv=document.getElementById('c'),ctx=cv.getContext('2d');
  let W,H,stars=[];
  function resize(){W=cv.width=window.innerWidth;H=cv.height=window.innerHeight}
  window.addEventListener('resize',resize);resize();
  for(let i=0;i<110;i++) stars.push({x:Math.random()*W,y:Math.random()*H,r:Math.random()*1.1+.2,a:Math.random(),da:(.002+Math.random()*.005)*(Math.random()<.5?1:-1)});
  function draw(){
    ctx.clearRect(0,0,W,H);
    stars.forEach(s=>{s.a+=s.da;if(s.a>=1||s.a<=0)s.da*=-1;ctx.globalAlpha=Math.max(0,Math.min(1,s.a))*.6+.1;ctx.fillStyle='#94A3B8';ctx.beginPath();ctx.arc(s.x,s.y,s.r,0,Math.PI*2);ctx.fill();});
    ctx.globalAlpha=1;requestAnimationFrame(draw);
  }
  draw();
})();
</script>
</body>
</html>`;
}

// ══════════════════════════════════════════════════
//  MAIN PANEL HTML — Obsidian Telecom Control Room
// ══════════════════════════════════════════════════
const PANEL_HTML = /* html */`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
<meta name="theme-color" content="#07090F"/>
<title>AnneBella — Admin Panel</title>
<link rel="manifest" href="/admin.webmanifest"/>
<link rel="icon" href="/admin-logo.svg" type="image/svg+xml"/>
<link rel="apple-touch-icon" href="/admin-logo.svg"/>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin/>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Space+Grotesk:wght@600;700&display=swap" rel="stylesheet"/>
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
:root{
  color-scheme:dark;
  --bg:#07090F;--surface:#0D111A;--elevated:#131926;--interactive:#192132;--input:#090D16;
  --border:rgba(148,163,184,.14);--border-strong:rgba(148,163,184,.24);--border-accent:rgba(16,185,129,.42);
  --glow:rgba(16,185,129,.08);
  --c:#34D399;--c-solid:#10B981;--c2:#38BDF8;
  --dark:var(--bg);--card:var(--surface);
  --text:#F1F5F9;--dim:#94A3B8;--muted:#64748B;--red:#FB7185;--red-bg:rgba(244,63,94,.12);--warn:#FBBF24;--warn-bg:rgba(245,158,11,.12);
  --sidebar:228px;--sidebar-rail:68px;--header:60px;--footer:42px;--bnav:68px;
  --font-display:"Space Grotesk",system-ui,sans-serif;
  --font-body:"Plus Jakarta Sans",system-ui,sans-serif;
  --font-mono:"JetBrains Mono",ui-monospace,monospace;
  --ease:cubic-bezier(.22,1,.36,1);
}
html,body{height:100dvh;overflow:hidden;color-scheme:dark}
body{
  font-family:var(--font-body);font-size:14px;line-height:1.5;
  background:
    radial-gradient(circle at 18px 18px,rgba(148,163,184,.045) 1px,transparent 1.2px) 0 0/28px 28px,
    radial-gradient(ellipse 80% 420px at 55% -160px,rgba(16,185,129,.16),transparent 70%),
    radial-gradient(ellipse 60% 360px at 92% 96%,rgba(56,189,248,.1),transparent 70%),
    var(--bg);
  color:var(--text);display:flex;flex-direction:column;
  -webkit-font-smoothing:antialiased;
}
.aurora-bg{position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden}
.aurora-bg::before,.aurora-bg::after{content:"";position:absolute;border-radius:50%;filter:blur(110px);opacity:.32;will-change:transform}
.aurora-bg::before{width:540px;height:540px;top:-220px;left:18%;background:radial-gradient(circle,rgba(16,185,129,.42),transparent 70%);animation:auroraDriftA 22s ease-in-out infinite alternate}
.aurora-bg::after{width:480px;height:480px;bottom:-220px;right:6%;background:radial-gradient(circle,rgba(56,189,248,.36),transparent 70%);animation:auroraDriftB 26s ease-in-out infinite alternate}
@keyframes auroraDriftA{0%{transform:translate3d(0,0,0) scale(1)}100%{transform:translate3d(60px,38px,0) scale(1.12)}}
@keyframes auroraDriftB{0%{transform:translate3d(0,0,0) scale(1)}100%{transform:translate3d(-55px,-32px,0) scale(1.08)}}
#stars{position:fixed;inset:0;z-index:0;pointer-events:none;opacity:.14}
:focus-visible{outline:2px solid var(--c);outline-offset:2px}
button,a,input,select,textarea{font-family:var(--font-body);touch-action:manipulation}

/* ── HEADER ── */
#header{
  position:relative;z-index:40;height:var(--header);flex-shrink:0;
  background:rgba(13,17,26,.88);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);
  border-bottom:1px solid var(--border);
  display:flex;align-items:center;padding:0 16px;gap:12px;
}
#sidebar-toggle{
  display:none;align-items:center;justify-content:center;
  width:40px;height:40px;border-radius:10px;border:1px solid var(--border);
  background:var(--elevated);color:var(--text);cursor:pointer;flex-shrink:0;
  transition:background-color 140ms ease,border-color 140ms ease,color 140ms ease;
}
#sidebar-toggle:hover{background:var(--interactive);border-color:var(--border-accent);color:var(--c)}
#sidebar-toggle svg{width:18px;height:18px;stroke:currentColor;stroke-width:1.8;fill:none;stroke-linecap:round;stroke-linejoin:round}
@media(min-width:700px){#sidebar-toggle{display:inline-flex}}
.logo-wrap{width:36px;height:36px;flex-shrink:0}
.logo-hex{
  width:36px;height:36px;border-radius:11px;
  background:linear-gradient(145deg,#13222e,#0a1019);
  border:1px solid rgba(52,211,153,.36);
  display:flex;align-items:center;justify-content:center;
  box-shadow:0 0 18px rgba(16,185,129,.16);
}
.logo-wrap .logo-mark{width:19px;height:15px}
.brand-col{flex:1;min-width:0}
.brand-name{
  font-family:var(--font-display);font-size:.96rem;font-weight:700;
  letter-spacing:-0.02em;color:var(--text);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}
.brand-sub{font-size:11px;color:var(--dim);font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.page-chip{
  display:none;align-items:center;gap:7px;
  background:var(--elevated);border:1px solid var(--border);border-radius:9px;
  padding:6px 12px;font-size:12.5px;font-weight:600;color:var(--text);white-space:nowrap;
}
.page-chip svg{stroke:var(--c)}
@media(min-width:760px){.page-chip{display:flex}}
.live-pill{
  display:flex;align-items:center;gap:6px;
  background:rgba(16,185,129,.12);border:1px solid rgba(52,211,153,.35);
  border-radius:999px;padding:5px 11px;flex-shrink:0;
}
.live-dot{width:7px;height:7px;border-radius:50%;background:var(--c);animation:dot-pulse 2s ease-in-out infinite;box-shadow:0 0 6px var(--c)}
@keyframes dot-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(.75)}}
.live-txt{font-family:var(--font-mono);font-size:10.5px;color:var(--c);letter-spacing:.08em;font-weight:700}
.logout-btn{
  display:inline-flex;align-items:center;gap:6px;min-height:38px;
  background:var(--red-bg);border:1px solid rgba(244,63,94,.3);border-radius:10px;
  padding:0 12px;font-size:12.5px;font-weight:600;color:var(--red);
  text-decoration:none;flex-shrink:0;
  transition:background-color 140ms ease,border-color 140ms ease;
}
.logout-btn:hover{background:rgba(244,63,94,.2);border-color:var(--red)}
.logout-btn svg{width:14px;height:14px;stroke:currentColor;stroke-width:1.9;fill:none;stroke-linecap:round;stroke-linejoin:round}

/* ── BODY ── */
#body-wrap{flex:1;display:flex;overflow:hidden;position:relative;z-index:5}

/* ── SIDEBAR ── */
#sidebar{
  position:relative;z-index:20;width:var(--sidebar);min-width:var(--sidebar);
  background:rgba(13,17,26,.82);backdrop-filter:blur(16px);
  border-right:1px solid var(--border);
  display:flex;flex-direction:column;padding:12px 10px;gap:4px;overflow:hidden;
  transition:width 220ms var(--ease),min-width 220ms var(--ease);flex-shrink:0;
}
.nav-item{
  width:100%;min-height:44px;display:flex;align-items:center;gap:12px;
  padding:0 12px;border-radius:10px;cursor:pointer;position:relative;
  color:var(--dim);font-weight:500;white-space:nowrap;border:1px solid transparent;
  transition:background-color 140ms ease,border-color 140ms ease,color 140ms ease;
}
.nav-item:hover{background:rgba(148,163,184,.08);color:var(--text)}
.nav-item:hover svg{stroke:var(--text)}
.nav-item.active{
  background:rgba(16,185,129,.12);border-color:rgba(52,211,153,.28);color:var(--c);font-weight:600;
}
.nav-item.active svg{stroke:var(--c)}
.nav-icon{width:20px;height:20px;display:flex;align-items:center;justify-content:center;flex-shrink:0}
.nav-icon svg{width:18px;height:18px;stroke:currentColor;stroke-width:1.75;fill:none;stroke-linecap:round;stroke-linejoin:round;transition:stroke 140ms ease}
.nav-label{font-size:13.5px;overflow:hidden;text-overflow:ellipsis;color:inherit;transition:opacity 160ms ease}
.nav-divider{height:1px;background:var(--border);margin:8px 6px;flex-shrink:0}

/* Collapsed sidebar on desktop toggle or tablet width */
body.sidebar-collapsed #sidebar{width:var(--sidebar-rail);min-width:var(--sidebar-rail);padding:12px 12px}
body.sidebar-collapsed #sidebar .nav-item{justify-content:center;padding:0}
body.sidebar-collapsed #sidebar .nav-label{display:none}
@media(min-width:700px) and (max-width:1023px){
  #sidebar{width:var(--sidebar-rail);min-width:var(--sidebar-rail);padding:12px 12px}
  #sidebar .nav-item{justify-content:center;padding:0}
  #sidebar .nav-label{display:none}
}
@media(max-width:699px){#sidebar{display:none}}

/* ── MAIN ── */
#main{flex:1;display:flex;flex-direction:column;overflow:hidden;min-width:0}
#content{
  flex:1;overflow-y:auto;overflow-x:hidden;
  padding:20px;padding-bottom:calc(28px + var(--bnav) + env(safe-area-inset-bottom));
  scrollbar-width:thin;scrollbar-color:rgba(148,163,184,.28) transparent;
}
@media(min-width:700px){#content{padding:24px;padding-bottom:calc(28px + var(--footer))}}
@media(max-width:480px){#content{padding:14px;padding-bottom:calc(28px + var(--bnav) + env(safe-area-inset-bottom))}}
#content::-webkit-scrollbar{width:6px}
#content::-webkit-scrollbar-thumb{background:rgba(148,163,184,.24);border-radius:999px}

/* ── MOBILE BOTTOM DOCK (Horizontal Snap Scroll) ── */
#bnav{
  display:none;position:fixed;bottom:0;left:0;right:0;z-index:50;
  min-height:var(--bnav);background:rgba(13,17,26,.95);
  backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);
  border-top:1px solid var(--border);
  overflow-x:auto;overflow-y:hidden;scrollbar-width:none;
  scroll-snap-type:x proximity;
  align-items:center;gap:6px;
  padding:6px 10px max(8px,env(safe-area-inset-bottom));
}
#bnav::-webkit-scrollbar{display:none}
@media(max-width:699px){#bnav{display:flex}}
.bnav-item{
  flex:0 0 auto;min-width:68px;min-height:50px;
  scroll-snap-align:center;
  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;
  padding:6px 10px;border-radius:12px;border:1px solid transparent;
  cursor:pointer;color:var(--dim);
  transition:background-color 140ms ease,border-color 140ms ease,color 140ms ease;
}
.bnav-item.active{
  background:rgba(16,185,129,.12);border-color:rgba(52,211,153,.3);color:var(--c);
}
.bnav-icon svg{width:19px;height:19px;stroke:currentColor;stroke-width:1.75;fill:none;stroke-linecap:round;stroke-linejoin:round}
.bnav-label{font-size:11px;font-weight:600;line-height:1;white-space:nowrap}

/* ── FOOTER ── */
#footer{
  display:none;height:var(--footer);flex-shrink:0;
  background:rgba(13,17,26,.85);backdrop-filter:blur(12px);
  border-top:1px solid var(--border);z-index:20;
  align-items:center;justify-content:space-between;padding:0 20px;
  font-size:12px;color:var(--dim);position:relative;
}
@media(min-width:700px){#footer{display:flex}}
.footer-left,.footer-right{display:flex;align-items:center;gap:12px}
.footer-sep{width:1px;height:12px;background:var(--border)}
.footer-status{display:flex;align-items:center;gap:6px;color:var(--c);font-weight:600}
.footer-dot{width:6px;height:6px;border-radius:50%;background:var(--c);box-shadow:0 0 6px var(--c)}
.footer-ver{font-family:var(--font-mono);font-size:11px;color:var(--text);font-weight:600}
#foot-time{font-family:var(--font-mono);font-variant-numeric:tabular-nums}

/* ── SECTIONS ── */
.section{display:none;max-width:1320px;margin:0 auto}
.section.active{display:block;animation:fade-in 200ms var(--ease) both}
@keyframes fade-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}

/* ── KPI BENTO STATS ── */
.stats-grid{
  display:grid;
  grid-template-columns:repeat(2,minmax(0,1fr));
  gap:12px;margin-bottom:18px;
}
@media(min-width:640px){.stats-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(min-width:1120px){.stats-grid{grid-template-columns:repeat(6,minmax(0,1fr))}}
.stat-card{
  background:linear-gradient(180deg,rgba(19,25,38,.88),rgba(13,17,26,.96));
  border:1px solid var(--border);border-radius:14px;
  padding:16px;position:relative;overflow:hidden;
  box-shadow:0 8px 24px rgba(0,0,0,.32),inset 0 1px 0 rgba(255,255,255,.03);
  transition:border-color 150ms ease,transform 150ms ease;
}
.stat-card:hover{border-color:var(--border-strong);transform:translateY(-1px)}
.stat-card::before{content:'';position:absolute;top:0;left:0;right:0;height:2px;background:linear-gradient(90deg,rgba(148,163,184,.55),transparent 80%)}
.stat-card:nth-child(2)::before{background:linear-gradient(90deg,var(--c),transparent 85%)}
.stat-card:nth-child(3)::before{background:linear-gradient(90deg,var(--red),transparent 85%)}
.stat-card:nth-child(4)::before{background:linear-gradient(90deg,var(--c2),transparent 85%)}
.stat-card:nth-child(5)::before{background:linear-gradient(90deg,var(--c),transparent 85%)}
.stat-card:nth-child(6)::before{background:linear-gradient(90deg,var(--warn),transparent 85%)}
.stat-icon{
  position:absolute;right:12px;top:12px;width:30px;height:30px;border-radius:9px;
  background:rgba(148,163,184,.08);border:1px solid var(--border);
  display:grid;place-items:center;
}
.stat-icon svg{width:15px;height:15px;stroke:var(--dim);stroke-width:1.75;fill:none;stroke-linecap:round;stroke-linejoin:round}
.stat-card:nth-child(2) .stat-icon svg,.stat-card:nth-child(5) .stat-icon svg{stroke:var(--c)}
.stat-card:nth-child(3) .stat-icon svg{stroke:var(--red)}
.stat-card:nth-child(4) .stat-icon svg{stroke:var(--c2)}
.stat-card:nth-child(6) .stat-icon svg{stroke:var(--warn)}
.stat-label{font-size:11.5px;font-weight:600;color:var(--dim);letter-spacing:.02em;margin-bottom:8px;padding-right:34px}
.stat-val{
  font-family:var(--font-mono);font-variant-numeric:tabular-nums;
  font-size:1.65rem;font-weight:700;color:var(--text);line-height:1.1;
}
.stat-card:nth-child(2) .stat-val,.stat-card:nth-child(5) .stat-val{color:var(--c)}
.stat-card:nth-child(3) .stat-val{color:var(--red)}
.stat-card:nth-child(4) .stat-val{color:var(--c2)}
.stat-card:nth-child(6) .stat-val{color:var(--warn)}

/* ── CARD ── */
.card{
  background:linear-gradient(180deg,rgba(19,25,38,.86),rgba(13,17,26,.96));
  border:1px solid var(--border);border-radius:14px;margin-bottom:16px;overflow:hidden;
  box-shadow:0 10px 28px rgba(0,0,0,.32),inset 0 1px 0 rgba(255,255,255,.03);
}
.card-header{
  padding:14px 18px;border-bottom:1px solid var(--border);
  display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;
  background:rgba(255,255,255,.015);
}
.card-title{
  display:flex;align-items:center;gap:9px;
  font-family:var(--font-display);font-size:.98rem;color:var(--text);font-weight:700;letter-spacing:-0.015em;
}
.card-title svg{width:17px;height:17px;stroke:var(--c);stroke-width:1.8;fill:none;stroke-linecap:round;stroke-linejoin:round;flex-shrink:0}
.card-body{padding:18px}

/* ── FORM ── */
.form-grid{display:grid;gap:12px;grid-template-columns:1fr}
@media(min-width:560px){.form-grid.c2{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(min-width:860px){.form-grid.c3{grid-template-columns:repeat(3,minmax(0,1fr))}}
.form-group{display:flex;flex-direction:column;gap:6px;min-width:0}
label{font-size:12px;font-weight:600;color:var(--dim)}
input,select,textarea{
  min-height:44px;background-color:var(--input);border:1px solid var(--border-strong);
  border-radius:10px;color:var(--text);font-family:var(--font-body);font-size:14px;
  padding:10px 12px;outline:none;width:100%;
  transition:border-color 150ms ease,box-shadow 150ms ease;
}
input::placeholder,textarea::placeholder{color:var(--muted)}
input:focus,select:focus,textarea:focus{border-color:var(--c);box-shadow:0 0 0 3px rgba(16,185,129,.16)}
textarea{resize:vertical;min-height:104px;line-height:1.5}
select option{background-color:var(--surface);color:var(--text)}

/* ── BUTTONS ── */
.btn{
  display:inline-flex;align-items:center;justify-content:center;gap:7px;
  min-height:42px;padding:0 16px;border-radius:10px;
  font-family:var(--font-body);font-size:13.5px;font-weight:600;
  cursor:pointer;border:1px solid var(--border-strong);background:var(--elevated);color:var(--text);
  transition:background-color 140ms ease,border-color 140ms ease,transform 120ms ease,box-shadow 140ms ease;
}
.btn:hover:not(:disabled){background:var(--interactive);border-color:rgba(148,163,184,.4)}
.btn:active:not(:disabled){transform:scale(.985)}
.btn:disabled{opacity:.5;cursor:not-allowed}
.btn svg{width:15px;height:15px;stroke:currentColor;stroke-width:1.85;fill:none;stroke-linecap:round;stroke-linejoin:round;flex-shrink:0}
.btn-primary{
  background:linear-gradient(180deg,#16C48A 0%,#0EA472 100%);
  border-color:rgba(52,211,153,.85);color:#031911;font-weight:700;
  box-shadow:0 6px 18px rgba(16,185,129,.22),inset 0 1px 0 rgba(255,255,255,.26);
}
.btn-primary:hover:not(:disabled){background:linear-gradient(180deg,#22D397 0%,#10B981 100%);border-color:#6EE7B7}
.btn-success{
  background:rgba(16,185,129,.14);border-color:rgba(52,211,153,.4);color:var(--c);
}
.btn-success:hover:not(:disabled){background:rgba(16,185,129,.24);border-color:var(--c)}
.btn-danger{
  background:var(--red-bg);border-color:rgba(244,63,94,.36);color:var(--red);
}
.btn-danger:hover:not(:disabled){background:rgba(244,63,94,.22);border-color:var(--red)}
.btn-sm{min-height:34px;padding:0 11px;font-size:12px;border-radius:8px}
.btn-full{width:100%;margin-top:12px}
.spin{display:inline-block;width:13px;height:13px;border:2px solid rgba(255,255,255,.25);border-top-color:currentColor;border-radius:50%;animation:spin .6s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}

/* ── TABLE ── */
.tbl-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch}
table{width:100%;border-collapse:collapse;font-size:13.5px;min-width:560px}
thead th{
  position:sticky;top:0;background:rgba(9,13,22,.96);
  padding:12px 14px;text-align:left;color:var(--dim);
  border-bottom:1px solid var(--border);font-size:11.5px;font-weight:600;
  letter-spacing:.03em;text-transform:uppercase;white-space:nowrap;
}
tbody td{padding:12px 14px;border-bottom:1px solid rgba(148,163,184,.08);vertical-align:middle}
tbody tr:last-child td{border-bottom:none}
tbody tr:hover{background:rgba(148,163,184,.045)}
.mono{font-family:var(--font-mono);font-variant-numeric:tabular-nums;color:#7DD3FC;font-size:12.5px}

/* ── BADGES ── */
.badge{
  display:inline-flex;align-items:center;gap:4px;padding:3px 9px;
  border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap;
}
.b-on,.b-active,.b-free{background:rgba(16,185,129,.14);color:var(--c);border:1px solid rgba(52,211,153,.32)}
.b-off,.b-used{background:rgba(148,163,184,.1);color:var(--dim);border:1px solid var(--border)}
.b-ban{background:var(--red-bg);color:var(--red);border:1px solid rgba(244,63,94,.32)}

/* ── TOAST ── */
#toast{
  position:fixed;top:72px;right:16px;z-index:9999;padding:12px 16px;
  border-radius:12px;font-size:13px;font-weight:600;max-width:min(340px,calc(100vw - 32px));
  border:1px solid var(--border);background:rgba(13,17,26,.96);backdrop-filter:blur(16px);
  display:flex;align-items:center;gap:9px;box-shadow:0 16px 40px rgba(0,0,0,.55);
  opacity:0;transform:translateY(-8px) translateX(20px);pointer-events:none;
  transition:transform 200ms var(--ease),opacity 200ms ease;
}
#toast svg{width:16px;height:16px;flex-shrink:0;stroke-width:2;fill:none;stroke-linecap:round;stroke-linejoin:round}
#toast.ok{opacity:1;transform:translateY(0) translateX(0);border-color:rgba(52,211,153,.45);color:var(--c)}
#toast.ok svg{stroke:var(--c)}
#toast.err{opacity:1;transform:translateY(0) translateX(0);border-color:rgba(244,63,94,.45);color:var(--red)}
#toast.err svg{stroke:var(--red)}

/* ── ADMIN NUMBER ROOM & MISC ── */
.search-row{display:flex;gap:8px;margin-bottom:14px}
.search-row input{flex:1}
.quick-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:14px}
@media(min-width:760px){.quick-actions{grid-template-columns:repeat(4,minmax(0,1fr))}}
.admin-number-layout{display:grid;gap:14px}
.admin-tools-grid{display:grid;grid-template-columns:1fr;gap:12px}
@media(min-width:900px){.admin-tools-grid{grid-template-columns:1fr 1fr}}
.mini-panel{border:1px solid var(--border);border-radius:12px;background:var(--input);padding:14px;min-height:110px}
.mini-title{display:flex;align-items:center;gap:7px;margin-bottom:10px;color:var(--text);font-family:var(--font-display);font-size:13px;font-weight:700}
.mini-title svg{width:15px;height:15px;stroke:var(--c);stroke-width:1.8;fill:none;stroke-linecap:round;stroke-linejoin:round}
.number-detail{
  border:1px solid var(--border-accent);border-radius:14px;
  background:radial-gradient(circle at 0% 0%,rgba(16,185,129,.12),transparent 60%),var(--input);
  padding:16px;min-height:132px;
}
.detail-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px;margin-top:12px}
@media(min-width:800px){.detail-grid{grid-template-columns:repeat(4,minmax(0,1fr))}}
.detail-label{font-size:11px;font-weight:600;color:var(--dim);text-transform:uppercase;letter-spacing:.03em}
.detail-value{font-family:var(--font-mono);font-variant-numeric:tabular-nums;font-size:13px;color:var(--text);margin-top:3px;word-break:break-all}
.sms-toolbar{display:grid;grid-template-columns:1fr;gap:8px;margin:4px 0}
@media(min-width:760px){.sms-toolbar{grid-template-columns:1.6fr .8fr auto auto}}
.sms-list{max-height:520px;overflow:auto;border:1px solid var(--border);border-radius:12px;background:var(--input)}
.sms-item{padding:14px 16px;border-bottom:1px solid rgba(148,163,184,.08);text-align:left}
.sms-item:last-child{border-bottom:none}
.sms-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px;flex-wrap:wrap}
.sms-sender{font-family:var(--font-display);font-weight:700;color:var(--c);font-size:13px}
.sms-time{font-family:var(--font-mono);font-variant-numeric:tabular-nums;color:var(--dim);font-size:11.5px;white-space:nowrap}
.sms-body{white-space:pre-wrap;color:var(--text);font-size:13.5px;line-height:1.55}
.saved-list,.search-list{max-height:260px;overflow:auto}
.saved-row,.search-row-result{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;border-top:1px solid rgba(148,163,184,.08);text-align:left}
.saved-row:first-child,.search-row-result:first-child{border-top:none}
.row-main{min-width:0}
.row-main .mono{display:block;color:var(--c);font-weight:600}
.user-actions{display:flex;gap:5px;flex-wrap:wrap;min-width:240px}
.access-line{display:flex;gap:5px;flex-wrap:wrap}
.credit-cell{font-family:var(--font-mono);font-variant-numeric:tabular-nums;color:var(--c);font-weight:700}
.empty{color:var(--dim);text-align:center;padding:28px 12px;font-size:13px}
.hint-note{display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:10px;border:1px solid rgba(245,158,11,.28);background:var(--warn-bg);color:var(--warn);font-size:12.5px;margin-bottom:12px}
.hint-note svg{width:16px;height:16px;stroke:currentColor;stroke-width:1.8;fill:none;flex-shrink:0}
.ch-item{display:flex;align-items:center;gap:12px;padding:12px 16px;border-bottom:1px solid rgba(148,163,184,.06)}
.bc-result{display:flex;gap:20px;padding:16px 0 4px;border-top:1px solid var(--border);margin-top:14px}
.bc-stat{text-align:center;flex:1}
.bc-stat-val{font-family:var(--font-mono);font-variant-numeric:tabular-nums;font-size:1.65rem;font-weight:700;color:var(--c);display:block}
.bc-stat-label{font-size:11.5px;font-weight:600;color:var(--dim);text-transform:uppercase;letter-spacing:.03em}
.prog-wrap{margin-top:12px;background:rgba(148,163,184,.12);border-radius:999px;height:6px;overflow:hidden}
.prog-bar{height:100%;background:linear-gradient(90deg,var(--c-solid),var(--c2));transition:width 320ms var(--ease);width:0}

/* ── MOBILE SCREEN-FIT (<= 699px, down to 360px) ── */
@media(max-width:559px){.spacer-label{display:none}}
@media(max-width:699px){
  #header{height:54px;padding:0 10px;gap:8px}
  .logo-wrap,.logo-hex{width:32px;height:32px}
  .brand-name{font-size:.88rem}
  .brand-sub{font-size:10px}
  .live-pill{padding:4px 8px;gap:5px}
  .live-txt{font-size:9.5px}
  .logout-btn{min-height:36px;padding:0 9px;font-size:12px}
  #content{padding:12px 10px calc(24px + var(--bnav) + env(safe-area-inset-bottom))}
  .stats-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:12px}
  .stat-card{padding:11px 12px;border-radius:12px}
  .stat-icon{width:26px;height:26px;right:9px;top:9px;border-radius:8px}
  .stat-icon svg{width:13px;height:13px}
  .stat-label{font-size:10.5px;margin-bottom:5px;padding-right:28px}
  .stat-val{font-size:1.35rem}
  .card{border-radius:12px;margin-bottom:12px}
  .card-header{padding:11px 13px;gap:8px}
  .card-title{font-size:.9rem}
  .card-body{padding:13px 12px}
  input,select,textarea{font-size:16px}
  table.compact-table{min-width:0}
  thead th,tbody td{padding:9px 10px;font-size:12.5px}
  #bnav{min-height:62px;padding:6px 8px max(8px,env(safe-area-inset-bottom));justify-content:flex-start}
  .bnav-item{min-width:64px;min-height:48px;padding:5px 8px}
  .bnav-label{font-size:10.5px}
  #toast{left:12px;right:12px;top:62px;max-width:none}
  .bc-result{gap:10px}
  .bc-stat-val{font-size:1.35rem}
}
@media(min-width:420px) and (max-width:699px){
  .stats-grid{grid-template-columns:repeat(3,minmax(0,1fr))}
}
/* ── CMD+K PALETTE ── */
#cmdk-open{
  display:inline-flex;align-items:center;gap:7px;min-height:36px;padding:0 11px;
  border-radius:10px;border:1px solid var(--border-strong);background:rgba(19,25,38,.78);
  color:var(--dim);font-size:12px;font-weight:600;cursor:pointer;flex-shrink:0;
  transition:border-color 140ms ease,color 140ms ease,background-color 140ms ease;
}
#cmdk-open:hover{border-color:var(--border-accent);color:var(--text);background:var(--interactive)}
#cmdk-open svg{width:14px;height:14px;stroke:currentColor;stroke-width:2;fill:none;stroke-linecap:round;stroke-linejoin:round}
#cmdk-open kbd{
  font-family:var(--font-mono);font-size:10px;font-weight:700;padding:2px 5px;
  border-radius:5px;border:1px solid var(--border);background:rgba(9,13,22,.85);color:var(--c);
}
#cmdk-overlay{
  position:fixed;inset:0;z-index:200;background:rgba(4,6,12,.72);
  backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
  display:none;align-items:flex-start;justify-content:center;padding:12vh 14px 20px;
}
#cmdk-overlay.open{display:flex;animation:fade-in 140ms var(--ease) both}
#cmdk-modal{
  width:min(540px,100%);border-radius:16px;overflow:hidden;
  background:linear-gradient(180deg,rgba(19,25,38,.96),rgba(11,15,24,.98));
  border:1px solid rgba(52,211,153,.32);
  box-shadow:0 32px 80px rgba(0,0,0,.72),inset 0 1px 0 rgba(255,255,255,.08);
}
.cmdk-head{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--border)}
.cmdk-head svg{width:16px;height:16px;stroke:var(--c);stroke-width:2;fill:none;flex-shrink:0}
#cmdk-input{
  flex:1;min-height:36px;height:36px;border:none;background:transparent;padding:0;
  color:var(--text);font-size:15px;box-shadow:none;
}
#cmdk-input:focus{box-shadow:none;border:none}
.cmdk-esc{font-family:var(--font-mono);font-size:10.5px;color:var(--muted);padding:3px 7px;border-radius:6px;border:1px solid var(--border);background:var(--input)}
#cmdk-list{max-height:340px;overflow-y:auto;padding:6px}
.cmdk-item{
  width:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:10px 12px;border-radius:10px;border:1px solid transparent;background:transparent;
  color:var(--text);font-size:13.5px;font-weight:600;cursor:pointer;text-align:left;
}
.cmdk-item:hover,.cmdk-item.active{background:rgba(16,185,129,.12);border-color:rgba(52,211,153,.3);color:var(--c)}
.cmdk-item span.cmdk-meta{font-family:var(--font-mono);font-size:10.5px;color:var(--muted);font-weight:500}
.cmdk-empty{padding:24px 12px;text-align:center;color:var(--dim);font-size:13px}

/* ── DASHBOARD HERO & ANALYTICS BENTO ── */
.ops-hero{
  display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-items:center;
  padding:18px 20px;margin-bottom:16px;border-radius:16px;position:relative;overflow:hidden;
  border:1px solid rgba(52,211,153,.28);
  background:
    radial-gradient(circle at 0% 0%,rgba(16,185,129,.16),transparent 52%),
    radial-gradient(circle at 100% 100%,rgba(56,189,248,.12),transparent 48%),
    linear-gradient(180deg,rgba(19,25,38,.82),rgba(13,17,26,.94));
  backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);
  box-shadow:0 16px 40px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.07);
}
@media(min-width:780px){.ops-hero{grid-template-columns:minmax(0,1fr) auto}}
.ops-hero::before{content:"";position:absolute;top:0;left:12%;right:12%;height:1px;background:linear-gradient(90deg,transparent,var(--c),var(--c2),transparent);opacity:.65}
.ops-hero-eyebrow{font-family:var(--font-mono);font-size:10.5px;font-weight:700;letter-spacing:.08em;color:var(--c);text-transform:uppercase;margin-bottom:4px}
.ops-hero h2{font-family:var(--font-display);font-size:1.35rem;font-weight:700;letter-spacing:-0.025em;color:var(--text);line-height:1.2}
.ops-hero-sub{display:flex;flex-wrap:wrap;gap:8px 14px;margin-top:8px;font-size:12.5px;color:var(--dim)}
.ops-hero-sub b{font-family:var(--font-mono);color:var(--text);font-variant-numeric:tabular-nums}
.ops-hero-actions{display:flex;flex-wrap:wrap;gap:8px}
.stat-sub{font-family:var(--font-mono);font-size:11px;color:var(--dim);margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.stat-spark{display:block;width:100%;height:26px;margin-top:6px;opacity:.85}
.analytics-bento{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;margin-bottom:16px}
@media(min-width:860px){.analytics-bento{grid-template-columns:minmax(0,1fr) minmax(0,1.35fr)}}
.donut-layout{display:flex;align-items:center;gap:18px;flex-wrap:wrap;justify-content:center}
@media(min-width:520px){.donut-layout{justify-content:flex-start}}
.donut-wrap{position:relative;width:152px;height:152px;flex-shrink:0}
.donut-wrap svg{width:152px;height:152px;transform:rotate(-90deg)}
.donut-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
.donut-center b{font-family:var(--font-mono);font-size:1.45rem;font-weight:700;color:var(--text);line-height:1.05;font-variant-numeric:tabular-nums}
.donut-center span{font-size:10.5px;color:var(--dim);font-weight:600;letter-spacing:.04em;text-transform:uppercase;margin-top:3px}
.donut-legend{display:grid;gap:10px;flex:1;min-width:140px}
.legend-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 11px;border-radius:10px;border:1px solid var(--border);background:var(--input)}
.legend-label{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600;color:var(--text)}
.legend-dot{width:9px;height:9px;border-radius:50%;flex-shrink:0}
.legend-val{font-family:var(--font-mono);font-size:12.5px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--text)}
.panel-bars{display:grid;gap:10px}
.pbar-row{display:grid;gap:5px}
.pbar-head{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12.5px}
.pbar-name{font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:65%}
.pbar-stats{font-family:var(--font-mono);font-size:11.5px;color:var(--dim);font-variant-numeric:tabular-nums;white-space:nowrap}
.pbar-stats b{color:var(--c)}
.pbar-track{height:8px;border-radius:999px;background:rgba(148,163,184,.12);overflow:hidden;display:flex}
.pbar-on{height:100%;background:linear-gradient(90deg,var(--c-solid),var(--c));transition:width 320ms var(--ease)}
.pbar-off{height:100%;background:rgba(244,63,94,.32);transition:width 320ms var(--ease)}

/* ── GLASS UPGRADE ON CARDS ── */
.card,.stat-card{backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px)}
.card{box-shadow:0 14px 36px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.06)}
.stat-card{background:linear-gradient(180deg,rgba(19,25,38,.76),rgba(13,17,26,.9));box-shadow:0 10px 26px rgba(0,0,0,.34),inset 0 1px 0 rgba(255,255,255,.06)}

/* ── EXACT BULK SMS NUMBER HISTORY TAB & USAGE CIRCLES ── */
.ah-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:14px}
@media(min-width:640px){.ah-stats{grid-template-columns:repeat(4,minmax(0,1fr))}}
.ah-stat{padding:11px 13px;border-radius:12px;border:1px solid var(--border);background:var(--input);display:flex;align-items:center;justify-content:space-between;gap:8px}
.ah-stat span{font-size:11.5px;font-weight:600;color:var(--dim)}
.ah-stat b{font-family:var(--font-mono);font-size:1.1rem;font-weight:700;color:var(--text);font-variant-numeric:tabular-nums}
.ah-toolbar{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;margin-bottom:14px}
@media(min-width:820px){.ah-toolbar{grid-template-columns:auto minmax(220px,1fr) auto;align-items:center}}
.ah-pills{display:flex;flex-wrap:wrap;gap:6px}
.ah-pill{
  min-height:36px;padding:0 11px;border-radius:999px;border:1px solid var(--border);
  background:var(--input);color:var(--dim);font-size:12px;font-weight:600;cursor:pointer;
  display:inline-flex;align-items:center;gap:6px;transition:all 140ms ease;
}
.ah-pill b{font-family:var(--font-mono);font-size:11px;color:inherit;opacity:.85}
.ah-pill:hover{border-color:var(--border-strong);color:var(--text)}
.ah-pill.active{border-color:rgba(52,211,153,.45);background:rgba(16,185,129,.14);color:var(--c)}
.history-list{display:grid;gap:9px}
.history-row{
  display:grid;grid-template-columns:minmax(0,1fr);gap:10px;align-items:center;
  padding:13px 14px;border-radius:12px;border:1px solid var(--border);background:var(--input);
  transition:border-color 140ms ease,background-color 140ms ease;
}
.history-row:hover{border-color:var(--border-strong);background:rgba(19,25,38,.72)}
@media(min-width:960px){.history-row{grid-template-columns:minmax(220px,1.25fr) auto auto auto}}
.history-main{display:grid;gap:3px;min-width:0}
.history-num-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.history-number{font-family:var(--font-mono);font-variant-numeric:tabular-nums;font-size:1.02rem;font-weight:700;color:var(--c)}
.history-sub{font-size:12.5px;color:var(--dim);word-break:break-word}
.history-time{font-family:var(--font-mono);font-size:11px;color:var(--muted)}
.history-badges{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.history-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.usage-panel{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:12px 14px;border-radius:12px;border:1px solid var(--border);background:var(--input)}
.usage-panel-left{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.usage-title{font-size:12.5px;font-weight:700;color:var(--text)}
.usage-circles{display:inline-flex;gap:6px}
.usage-circles button{
  width:34px;height:34px;min-height:34px;padding:0;border-radius:50%;
  border:1px solid var(--border-strong);background:var(--surface);color:var(--dim);
  font-size:13px;font-weight:700;cursor:pointer;display:grid;place-items:center;
  transition:all 140ms ease;
}
.usage-circles button:hover{border-color:var(--text);color:var(--text)}
.usage-circles button.used.selected{border-color:var(--c);background:rgba(16,185,129,.16);color:var(--c)}
.usage-circles button.unused.selected{border-color:var(--red);background:var(--red-bg);color:var(--red)}
.usage-circles button.clear.selected{border-color:var(--c2);background:rgba(56,189,248,.14);color:var(--c2)}
.badge.usage-used{background:rgba(16,185,129,.14);color:var(--c);border:1px solid rgba(52,211,153,.35)}
.badge.usage-unused{background:var(--red-bg);color:var(--red);border:1px solid rgba(244,63,94,.35)}
.badge.usage-new{background:rgba(148,163,184,.1);color:var(--dim);border:1px solid var(--border)}
.copy-chip{
  min-height:28px;height:28px;padding:0 9px;border-radius:7px;
  border:1px solid var(--border-accent);background:rgba(16,185,129,.1);color:var(--c);
  font-size:11px;font-weight:700;cursor:pointer;
}
.copy-chip:hover{background:rgba(16,185,129,.2)}
@media(max-width:480px){
  #cmdk-open span,#cmdk-open kbd{display:none}
  #cmdk-open{width:36px;padding:0;justify-content:center}
  .history-actions .btn{flex:1 1 auto}
  .ops-hero-actions{width:100%}
  .ops-hero-actions .btn{flex:1 1 auto}
}
@media(max-width:400px){
  .brand-sub{display:none}
  .logout-btn span{display:none}
  .logout-btn{width:36px;padding:0;justify-content:center}
}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}#stars,.aurora-bg{display:none!important}}
</style>
</head>
<body>
<div class="aurora-bg" aria-hidden="true"></div>
<canvas id="stars" aria-hidden="true"></canvas>

<!-- HEADER -->
<header id="header">
  <button type="button" id="sidebar-toggle" aria-label="Toggle navigation" aria-expanded="true" title="Toggle sidebar">
    <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
  </button>
  <div class="logo-wrap">
    <div class="logo-hex">
      <svg class="logo-mark" viewBox="0 0 90 72" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <linearGradient id="ab-head-tl" x1="0" y1="0" x2="45" y2="72" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#34D399"/><stop offset="100%" stop-color="#A7F3D0"/></linearGradient>
          <linearGradient id="ab-head-tr" x1="90" y1="0" x2="45" y2="72" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#0EA5E9"/><stop offset="100%" stop-color="#7DD3FC"/></linearGradient>
        </defs>
        <path d="M2 2 L26 2 L47 62 L36 72 Z" fill="url(#ab-head-tl)"/>
        <path d="M12 2 L26 2 L47 62 L40 62 Z" fill="#10B981" opacity=".55"/>
        <path d="M88 2 L64 2 L43 62 L54 72 Z" fill="url(#ab-head-tr)"/>
        <path d="M78 2 L64 2 L43 62 L50 62 Z" fill="#0284C7" opacity=".45"/>
      </svg>
    </div>
  </div>
  <div class="brand-col">
    <div class="brand-name">AnneBella Panel</div>
    <div class="brand-sub">Admin Control Centre</div>
  </div>
  <div class="page-chip" id="desk-title">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
    Dashboard
  </div>
  <button type="button" id="cmdk-open" aria-label="Open quick command palette" title="Quick jump (Ctrl+K)">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
    <span>Jump</span>
    <kbd>Ctrl K</kbd>
  </button>
  <div class="live-pill"><div class="live-dot" aria-hidden="true"></div><span class="live-txt">LIVE</span></div>
  <a href="/admin/logout" class="logout-btn" aria-label="Logout">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
    <span>Logout</span>
  </a>
</header>

<!-- BODY -->
<div id="body-wrap">
  <nav id="sidebar" aria-label="Admin sections">
    <div class="nav-item active" data-tab="dashboard" role="button" tabindex="0" aria-current="page"><div class="nav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></div><span class="nav-label">Dashboard</span></div>
    <div class="nav-item" data-tab="panels" role="button" tabindex="0"><div class="nav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg></div><span class="nav-label">Panels</span></div>
    <div class="nav-item" data-tab="adminnumber" role="button" tabindex="0"><div class="nav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/><path d="M8 6h8"/></svg></div><span class="nav-label">Admin Number</span></div>
    <div class="nav-item" data-tab="history" role="button" tabindex="0"><div class="nav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 3v6h6"/><path d="M12 7v5l3 2"/></svg></div><span class="nav-label">Number History</span></div>
    <div class="nav-divider" aria-hidden="true"></div>
    <div class="nav-item" data-tab="users" role="button" tabindex="0"><div class="nav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></div><span class="nav-label">Users</span></div>
    <div class="nav-item" data-tab="giftcards" role="button" tabindex="0"><div class="nav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><path d="M12 22V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/></svg></div><span class="nav-label">Gift Cards</span></div>
    <div class="nav-divider" aria-hidden="true"></div>
    <div class="nav-item" data-tab="broadcast" role="button" tabindex="0"><div class="nav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg></div><span class="nav-label">Broadcast</span></div>
    <div class="nav-item" data-tab="channels" role="button" tabindex="0"><div class="nav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></div><span class="nav-label">Channels</span></div>
  </nav>

  <main id="main">
    <div id="content">

      <!-- DASHBOARD -->
      <div class="section active" id="tab-dashboard">
        <div class="ops-hero">
          <div>
            <div class="ops-hero-eyebrow">Live Operations Telemetry</div>
            <h2>Fleet Command &amp; SMS Control Suite</h2>
            <div class="ops-hero-sub">
              <span>Fleet Health: <b id="dash-health-pct">—</b></span>
              <span>Connected Panels: <b id="dash-panel-count">—</b></span>
              <span>History Records: <b id="dash-history-count">—</b></span>
            </div>
          </div>
          <div class="ops-hero-actions">
            <button type="button" class="btn btn-primary btn-sm" onclick="switchTab('adminnumber')"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/></svg>Admin Number</button>
            <button type="button" class="btn btn-sm" onclick="switchTab('history')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 3v6h6"/><path d="M12 7v5l3 2"/></svg>Number History</button>
            <button type="button" class="btn btn-success btn-sm" onclick="loadDashboard()"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>Refresh</button>
          </div>
        </div>
        <div class="stats-grid">
          <div class="stat-card"><div class="stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg></div><div class="stat-label">Total Devices</div><div class="stat-val" id="s-devices">—</div><div class="stat-sub" id="s-devices-sub">Scanning panels</div><svg class="stat-spark" viewBox="0 0 120 26" aria-hidden="true"><path d="M0 20 L20 17 L40 19 L60 12 L80 14 L100 8 L120 6" fill="none" stroke="rgba(148,163,184,.55)" stroke-width="1.8" stroke-linecap="round"/></svg></div>
          <div class="stat-card"><div class="stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></div><div class="stat-label">Online</div><div class="stat-val" id="s-online">—</div><div class="stat-sub" id="s-online-sub">Live ratio</div><svg class="stat-spark" viewBox="0 0 120 26" aria-hidden="true"><path d="M0 22 L20 18 L40 15 L60 16 L80 9 L100 10 L120 4" fill="none" stroke="#34D399" stroke-width="1.9" stroke-linecap="round"/></svg></div>
          <div class="stat-card"><div class="stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg></div><div class="stat-label">Offline</div><div class="stat-val" id="s-offline">—</div><div class="stat-sub" id="s-offline-sub">Standby share</div><svg class="stat-spark" viewBox="0 0 120 26" aria-hidden="true"><path d="M0 8 L20 10 L40 13 L60 12 L80 16 L100 18 L120 20" fill="none" stroke="#FB7185" stroke-width="1.8" stroke-linecap="round"/></svg></div>
          <div class="stat-card"><div class="stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg></div><div class="stat-label">Total Users</div><div class="stat-val" id="s-users">—</div><div class="stat-sub" id="s-users-sub">Bot registry</div><svg class="stat-spark" viewBox="0 0 120 26" aria-hidden="true"><path d="M0 22 L20 20 L40 17 L60 15 L80 11 L100 8 L120 5" fill="none" stroke="#38BDF8" stroke-width="1.8" stroke-linecap="round"/></svg></div>
          <div class="stat-card"><div class="stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></div><div class="stat-label">Active Users</div><div class="stat-val" id="s-active">—</div><div class="stat-sub" id="s-active-sub">Active ratio</div><svg class="stat-spark" viewBox="0 0 120 26" aria-hidden="true"><path d="M0 19 L20 16 L40 18 L60 12 L80 10 L100 7 L120 6" fill="none" stroke="#34D399" stroke-width="1.8" stroke-linecap="round"/></svg></div>
          <div class="stat-card"><div class="stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/></svg></div><div class="stat-label">Gift Cards</div><div class="stat-val" id="s-gifts">—</div><div class="stat-sub" id="s-gifts-sub">Issued vouchers</div><svg class="stat-spark" viewBox="0 0 120 26" aria-hidden="true"><path d="M0 18 L24 14 L48 16 L72 11 L96 13 L120 8" fill="none" stroke="#FBBF24" stroke-width="1.8" stroke-linecap="round"/></svg></div>
        </div>
        <div class="analytics-bento">
          <div class="card" style="margin-bottom:0">
            <div class="card-header">
              <span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 1 10 10h-10z"/></svg>Fleet Health</span>
              <span class="badge b-active" id="fleet-health-badge">Live</span>
            </div>
            <div class="card-body">
              <div class="donut-layout">
                <div class="donut-wrap">
                  <svg id="fleet-donut-svg" viewBox="0 0 120 120" role="img" aria-label="Fleet online vs offline donut chart">
                    <circle cx="60" cy="60" r="46" fill="none" stroke="rgba(148,163,184,.14)" stroke-width="13"/>
                    <circle id="fleet-donut-arc" cx="60" cy="60" r="46" fill="none" stroke="url(#fleetGrad)" stroke-width="13" stroke-linecap="round" stroke-dasharray="0 289.03"/>
                    <defs><linearGradient id="fleetGrad" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="#10B981"/><stop offset="100%" stop-color="#38BDF8"/></linearGradient></defs>
                  </svg>
                  <div class="donut-center"><b id="fleet-donut-pct">—</b><span>Online</span></div>
                </div>
                <div class="donut-legend" id="fleet-donut-legend">
                  <div class="legend-row"><span class="legend-label"><i class="legend-dot" style="background:#34D399"></i>Online</span><span class="legend-val">—</span></div>
                  <div class="legend-row"><span class="legend-label"><i class="legend-dot" style="background:#FB7185"></i>Offline</span><span class="legend-val">—</span></div>
                </div>
              </div>
            </div>
          </div>
          <div class="card" style="margin-bottom:0">
            <div class="card-header">
              <span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>Panel Capacity Distribution</span>
              <span class="badge b-off" id="panel-bars-count">Top panels</span>
            </div>
            <div class="card-body">
              <div id="panel-bars" class="panel-bars"><div class="empty" style="padding:18px 0">Loading panel distribution…</div></div>
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-header">
            <span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15a4 4 0 0 1-4 4H7l-4 4V5a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"/></svg>SMS Log Forwarding</span>
            <span id="sms-log-status" class="badge b-active">Checking…</span>
          </div>
          <div class="card-body">
            <div class="quick-actions" style="margin:0">
              <button type="button" class="btn btn-success" id="sms-log-on" onclick="setSmsLogEnabled(true)"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>Turn On</button>
              <button type="button" class="btn btn-danger" id="sms-log-off" onclick="setSmsLogEnabled(false)"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>Turn Off</button>
            </div>
            <div class="form-grid c2" style="margin-top:14px">
              <div class="form-group"><label for="sms-log-chat-id">SMS Log Chat ID</label><input id="sms-log-chat-id" placeholder="-1002847599431 or @logchannel"/></div>
              <div class="form-group"><label class="spacer-label">&nbsp;</label><button type="button" class="btn btn-primary" onclick="saveSmsLogChatId()"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/></svg>Save Log Chat</button></div>
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-header">
            <span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>Panel Breakdown</span>
            <button type="button" class="btn btn-success btn-sm" onclick="loadDashboard()"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>Refresh</button>
          </div>
          <div class="card-body" style="padding:0"><div class="tbl-wrap"><table class="compact-table"><thead><tr><th>#</th><th>Panel</th><th>Total</th><th>Online</th><th>Offline</th></tr></thead><tbody id="panel-tbody"><tr><td colspan="5" class="empty">Loading…</td></tr></tbody></table></div></div>
        </div>
      </div>

      <!-- PANELS -->
      <div class="section" id="tab-panels">
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Add Firebase Panel</span></div>
          <div class="card-body">
            <div class="form-grid c2">
              <div class="form-group" style="grid-column:1/-1"><label for="p-name">Panel Name</label><input id="p-name" placeholder="e.g. Main Panel"/></div>
              <div class="form-group"><label for="p-url">Firebase Realtime DB URL</label><input id="p-url" placeholder="https://project-rtdb.firebaseio.com"/></div>
              <div class="form-group"><label for="p-secret">Secret / Auth Token</label><input id="p-secret" type="password" placeholder="Firebase Database Secret"/></div>
            </div>
            <button type="button" class="btn btn-primary btn-full" onclick="addPanel()"><span id="p-spin" style="display:none" class="spin"></span><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Add Panel</button>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h10"/><path d="M17 15v6"/><path d="M14 18h6"/></svg>Bulk Add Firebase</span></div>
          <div class="card-body">
            <div class="form-grid c2">
              <div class="form-group"><label for="bulk-prefix">Name Prefix</label><input id="bulk-prefix" placeholder="Firebase Panel"/></div>
              <div class="form-group"><label for="bulk-secret">Same Secret / Auth Token</label><input id="bulk-secret" type="password" placeholder="One auth key for all URLs"/></div>
              <div class="form-group" style="grid-column:1/-1"><label for="bulk-urls">Firebase URLs</label><textarea id="bulk-urls" placeholder="Paste one Firebase Realtime DB URL per line…"></textarea></div>
            </div>
            <button type="button" class="btn btn-success btn-full" onclick="addBulkPanels()"><span id="bulk-spin" style="display:none" class="spin"></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>Add Bulk Panels</button>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>Registered Panels</span><button type="button" class="btn btn-danger btn-sm" onclick="clearAllPanels(this)"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>Clear All</button></div>
          <div class="card-body" style="padding:0"><div class="tbl-wrap"><table><thead><tr><th>#</th><th>Name</th><th>Firebase URL</th><th>Added</th><th>Action</th></tr></thead><tbody id="panels-tbody"><tr><td colspan="5" class="empty">Loading…</td></tr></tbody></table></div></div>
        </div>
      </div>

      <!-- ADMIN NUMBER -->
      <div class="section" id="tab-adminnumber">
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/><path d="M8 6h8"/></svg>Admin Number Room</span></div>
          <div class="card-body">
            <div class="admin-number-layout">
              <button type="button" class="btn btn-primary btn-full" style="margin-top:0" onclick="adminGetNumber(this)"><span id="admin-num-spin" style="display:none" class="spin"></span><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/></svg>Get Random Number</button>
              <div class="admin-tools-grid">
                <div class="mini-panel">
                  <div class="mini-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>Saved Numbers</div>
                  <div id="admin-saved-numbers" class="saved-list empty">No saved numbers yet</div>
                </div>
                <div class="mini-panel">
                  <div class="mini-title"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>Search Number</div>
                  <div class="search-row" style="margin-bottom:8px"><input id="admin-number-search" placeholder="Search number or device ID…" aria-label="Search number or device ID"/><button type="button" class="btn btn-primary" aria-label="Search" onclick="adminSearchNumber(this)"><span id="admin-search-spin" style="display:none" class="spin"></span><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg></button></div>
                  <div id="admin-search-results" class="search-list empty">Search saved Firebase panels</div>
                </div>
              </div>
              <div class="number-detail" id="admin-number-result">No admin number generated yet</div>
              <div id="admin-number-usage" class="usage-panel" style="display:none">
                <div class="usage-panel-left">
                  <span class="usage-title">Previous number status</span>
                  <div id="admin-usage-circles" class="usage-circles">
                    <button type="button" class="used" data-admin-usage="used" title="Used" onclick="adminMarkCurrentUsage('used')">✓</button>
                    <button type="button" class="unused" data-admin-usage="unused" title="Received but not used" onclick="adminMarkCurrentUsage('unused')">×</button>
                    <button type="button" class="clear" data-admin-usage="new" title="Clear status" onclick="adminMarkCurrentUsage('new')">○</button>
                  </div>
                </div>
                <small id="admin-repeat-info" style="color:var(--dim);font-size:12px">All blank = this number has not appeared before.</small>
              </div>
              <div class="quick-actions">
                <button type="button" class="btn btn-success" onclick="adminToggleLiveSms(this)"><svg viewBox="0 0 24 24" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg><span id="admin-live-label">Live SMS</span></button>
                <button type="button" class="btn" onclick="adminLoadSmsHistory()"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 3v6h6"/><path d="M12 7v5l3 2"/></svg>Load 100 SMS</button>
                <button type="button" class="btn" onclick="adminSaveCurrentNumber()"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>Save Number</button>
                <button type="button" class="btn btn-danger" onclick="adminClearCurrentNumber()"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>Clear</button>
              </div>
              <div class="form-grid c3">
                <div class="form-group"><label for="admin-send-to">Send To</label><input id="admin-send-to" placeholder="91XXXXXXXXXX"/></div>
                <div class="form-group"><label for="admin-send-sim">SIM Slot</label><select id="admin-send-sim"><option value="1">SIM 1</option><option value="2">SIM 2</option></select></div>
                <div class="form-group"><label class="spacer-label">&nbsp;</label><button type="button" class="btn btn-success" onclick="adminSendSms(this)"><span id="admin-send-spin" style="display:none" class="spin"></span><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>Send SMS</button></div>
                <div class="form-group" style="grid-column:1/-1"><label for="admin-send-message">Message</label><textarea id="admin-send-message" placeholder="Type SMS message here…"></textarea></div>
              </div>
              <div id="admin-live-box" class="mini-panel">Live SMS not started</div>
              <div class="sms-toolbar">
                <input id="admin-sms-search" placeholder="Search sender, OTP, number, message…" aria-label="Search SMS history" oninput="adminRenderCurrentSms()"/>
                <select id="admin-sms-filter" aria-label="Filter SMS history" onchange="adminRenderCurrentSms()"><option value="all">All SMS</option><option value="otp">OTP Only</option><option value="today">Today</option></select>
                <button type="button" class="btn btn-success" onclick="adminLoadSmsHistory()"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>Refresh</button>
                <button type="button" class="btn btn-danger" onclick="adminClearSmsFilter()"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>Reset</button>
              </div>
              <div id="admin-sms-history" class="sms-list"><div class="empty">Select a number and load SMS history</div></div>
            </div>
          </div>
        </div>
      </div>

      <!-- NUMBER HISTORY (Exact Bulk SMS Parity) -->
      <div class="section" id="tab-history">
        <div class="ah-stats">
          <div class="ah-stat"><span>Total</span><b id="ah-total">0</b></div>
          <div class="ah-stat"><span>Saved</span><b id="ah-saved" style="color:var(--warn)">0</b></div>
          <div class="ah-stat"><span>Used</span><b id="ah-used" style="color:var(--c)">0</b></div>
          <div class="ah-stat"><span>Not used</span><b id="ah-unused" style="color:var(--red)">0</b></div>
        </div>
        <div class="card">
          <div class="card-header">
            <span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 3v6h6"/><path d="M12 7v5l3 2"/></svg>Number History</span>
            <span class="badge b-off">Reusable records · check live only when needed</span>
          </div>
          <div class="card-body">
            <div class="ah-toolbar">
              <div class="ah-pills" id="ah-filter-pills">
                <button type="button" class="ah-pill active" data-ah-filter="all" aria-pressed="true" onclick="setAdminHistoryFilter('all')">All <b id="ah-c-all">0</b></button>
                <button type="button" class="ah-pill" data-ah-filter="saved" aria-pressed="false" onclick="setAdminHistoryFilter('saved')">Saved <b id="ah-c-saved">0</b></button>
                <button type="button" class="ah-pill" data-ah-filter="used" aria-pressed="false" onclick="setAdminHistoryFilter('used')">Used <b id="ah-c-used">0</b></button>
                <button type="button" class="ah-pill" data-ah-filter="unused" aria-pressed="false" onclick="setAdminHistoryFilter('unused')">Not used <b id="ah-c-unused">0</b></button>
                <button type="button" class="ah-pill" data-ah-filter="online" aria-pressed="false" onclick="setAdminHistoryFilter('online')">Online <b id="ah-c-online">0</b></button>
              </div>
              <input id="admin-history-filter" placeholder="Search number, panel or device" aria-label="Search history" oninput="renderAdminHistory()"/>
              <button type="button" class="btn btn-success btn-sm" onclick="loadAdminHistory()"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>Refresh</button>
            </div>
            <div id="admin-history-list" class="history-list"><div class="empty">Loading number history…</div></div>
          </div>
        </div>
      </div>

      <!-- USERS -->
      <div class="section" id="tab-users">
        <div class="search-row"><input id="u-search" placeholder="Search name, @username, Telegram ID…" aria-label="Search bot users" oninput="searchUsers()"/><button type="button" class="btn btn-success" aria-label="Reload users" onclick="loadUsers()"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg></button></div>
        <div class="quick-actions">
          <button type="button" class="btn" onclick="exportUsers()"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Export CSV</button>
          <button type="button" class="btn btn-success" onclick="bulkCredits('add')"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Bulk Add</button>
          <button type="button" class="btn" onclick="bulkCredits('set')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>Bulk Set</button>
          <button type="button" class="btn btn-danger" onclick="clearUserSearch()"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>Clear Filter</button>
        </div>
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>Bot Users</span><span id="user-count" class="badge b-off"></span></div>
          <div class="card-body" style="padding:0"><div class="tbl-wrap"><table><thead><tr><th>#</th><th>Name</th><th>TG ID</th><th>Credits</th><th>Access</th><th>Refs</th><th>Status</th><th>Actions</th></tr></thead><tbody id="users-tbody"><tr><td colspan="8" class="empty">Loading…</td></tr></tbody></table></div></div>
        </div>
      </div>

      <!-- GIFT CARDS -->
      <div class="section" id="tab-giftcards">
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>Payment Info</span></div>
          <div class="card-body">
            <div class="form-grid c3">
              <div class="form-group"><label for="pay-upi">UPI ID</label><input id="pay-upi" placeholder="gauravpayout@fam"/></div>
              <div class="form-group"><label for="pay-binance">Binance ID</label><input id="pay-binance" placeholder="1114491025"/></div>
              <div class="form-group"><label for="pay-trc20">TRC20 Address</label><input id="pay-trc20" placeholder="TRC20 USDT address"/></div>
              <div class="form-group"><label for="pay-bep20">BEP20 Address</label><input id="pay-bep20" placeholder="BEP20 USDT address"/></div>
              <div class="form-group"><label for="pay-erc20">ERC20 Address</label><input id="pay-erc20" placeholder="ERC20 USDT address"/></div>
              <div class="form-group"><label>Status</label><div id="pay-status" class="mini-panel" style="min-height:44px;padding:10px 12px;display:flex;align-items:center;color:var(--dim);font-size:12.5px">Loading payment info…</div></div>
            </div>
            <button type="button" class="btn btn-primary btn-full" onclick="savePaymentSettings()"><span id="pay-spin" style="display:none" class="spin"></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/></svg>Save Payment Info</button>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>Create Task</span></div>
          <div class="card-body">
            <div class="form-grid c3">
              <div class="form-group"><label for="task-title">Task Title</label><input id="task-title" placeholder="Join AnneBella Channel"/></div>
              <div class="form-group"><label for="task-type">Task Type</label><select id="task-type"><option value="channel">Channel Join</option><option value="group">Group Join</option><option value="community">Community</option><option value="custom">Custom Link</option></select></div>
              <div class="form-group"><label for="task-reward">Reward Credits</label><input id="task-reward" type="number" placeholder="0"/></div>
              <div class="form-group" style="grid-column:1/-1"><label for="task-url">Task URL</label><input id="task-url" placeholder="https://t.me/channelname or https://whatsapp.com/channel/…"/></div>
              <div class="form-group" style="grid-column:1/-1"><label for="task-desc">Description</label><textarea id="task-desc" placeholder="Tell users what they need to join or complete…"></textarea></div>
            </div>
            <button type="button" class="btn btn-success btn-full" onclick="createTask()"><span id="task-spin" style="display:none" class="spin"></span><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Create Task</button>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>Mini App Tasks</span><button type="button" class="btn btn-sm" aria-label="Refresh tasks" onclick="loadTasks()"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg></button></div>
          <div class="card-body" style="padding:0"><div class="tbl-wrap"><table><thead><tr><th>Title</th><th>Type</th><th>Reward</th><th>Status</th><th>Action</th></tr></thead><tbody id="task-tbody"><tr><td colspan="5" class="empty">Loading…</td></tr></tbody></table></div></div>
        </div>
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><path d="M12 22V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/></svg>Generate Gift Card</span></div>
          <div class="card-body">
            <div class="form-grid c3">
              <div class="form-group"><label for="gc-code">Code</label><div style="display:flex;gap:8px"><input id="gc-code" placeholder="AUTO or custom" style="flex:1"/><button type="button" class="btn btn-sm" onclick="genCode()">Gen</button></div></div>
              <div class="form-group"><label for="gc-type">Type</label><select id="gc-type"><option value="hours">Hours (Get Number)</option><option value="credits">SMS Credits</option></select></div>
              <div class="form-group"><label for="gc-value">Value</label><input id="gc-value" type="number" placeholder="12 hours / 500 credits"/></div>
            </div>
            <button type="button" class="btn btn-primary btn-full" onclick="createGiftCard()"><span id="gc-spin" style="display:none" class="spin"></span><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Create Gift Card</button>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>All Gift Cards</span><button type="button" class="btn btn-sm" aria-label="Refresh gift cards" onclick="loadGiftCards()"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg></button></div>
          <div class="card-body" style="padding:0"><div class="tbl-wrap"><table><thead><tr><th>Code</th><th>Type</th><th>Value</th><th>Status</th><th>Used By</th><th>Created</th><th></th></tr></thead><tbody id="gc-tbody"><tr><td colspan="7" class="empty">Loading…</td></tr></tbody></table></div></div>
        </div>
      </div>

      <!-- BROADCAST -->
      <div class="section" id="tab-broadcast">
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>Send Broadcast</span></div>
          <div class="card-body">
            <div class="form-group" style="margin-bottom:12px"><label for="bc-msg">Message — HTML: &lt;b&gt; &lt;i&gt; &lt;code&gt; &lt;a href&gt;</label><textarea id="bc-msg" placeholder="Yahan apna message type karo…"></textarea></div>
            <div class="hint-note"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg><span>Banned users skip honge · 50ms delay per message</span></div>
            <button type="button" class="btn btn-primary btn-full" id="bc-btn" style="margin-top:0" onclick="doBroadcast()"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>Send to All Users</button>
            <div class="prog-wrap" id="bc-prog" style="display:none"><div class="prog-bar" id="bc-bar"></div></div>
            <div class="bc-result" id="bc-result" style="display:none">
              <div class="bc-stat"><span class="bc-stat-val" id="bc-sent">0</span><span class="bc-stat-label">Sent</span></div>
              <div class="bc-stat"><span class="bc-stat-val" id="bc-failed" style="color:var(--red)">0</span><span class="bc-stat-label">Failed</span></div>
              <div class="bc-stat"><span class="bc-stat-val" id="bc-total">0</span><span class="bc-stat-label">Total</span></div>
            </div>
          </div>
        </div>
      </div>

      <!-- CHANNELS -->
      <div class="section" id="tab-channels">
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Add Required Channel</span></div>
          <div class="card-body">
            <div class="empty" style="margin-bottom:12px;padding:0;text-align:left">Membership check uses channel @username or numeric -100 ID. Label, invite URL and emoji control the premium force-join button shown in bot.</div>
            <div class="form-grid c3">
              <div class="form-group"><label for="ch-id">Channel ID / Username</label><input id="ch-id" placeholder="@channelname or -100…"/></div>
              <div class="form-group"><label for="ch-label">Button Title</label><input id="ch-label" placeholder="AnneBella Network"/></div>
              <div class="form-group"><label for="ch-url">Invite URL</label><input id="ch-url" placeholder="https://t.me/channelname"/></div>
              <div class="form-group"><label for="ch-emoji">Premium Emoji ID</label><input id="ch-emoji" placeholder="5372849966689566579"/></div>
            </div>
            <div class="quick-actions" style="margin-top:14px;margin-bottom:0">
              <button type="button" class="btn btn-primary" id="ch-save-btn" onclick="saveChannel()"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Add Channel</button>
              <button type="button" class="btn btn-danger" onclick="resetChannelForm()"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>Cancel Edit</button>
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><span class="card-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>Force-Join Channels</span><button type="button" class="btn btn-success btn-sm" onclick="loadChannels()"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>Refresh</button></div>
          <div class="card-body" style="padding:0"><div class="tbl-wrap"><table><thead><tr><th>Title</th><th>Chat ID</th><th>Invite URL</th><th>Emoji</th><th>Controls</th></tr></thead><tbody id="ch-tbody"><tr><td colspan="5" class="empty">Loading…</td></tr></tbody></table></div></div>
        </div>
      </div>

    </div>
  </main>
</div>

<!-- FOOTER -->
<footer id="footer">
  <div class="footer-left"><span class="footer-ver">v3.0</span><div class="footer-sep"></div><span>AnneBella SMS Panel</span><div class="footer-sep"></div><span id="foot-time"></span></div>
  <div class="footer-right"><div class="footer-status"><div class="footer-dot" aria-hidden="true"></div><span>Bot Online</span></div><div class="footer-sep"></div><span>AnneBella Control Room</span></div>
</footer>

<!-- BOTTOM NAV (Horizontal Snap Scroll) -->
<nav id="bnav" aria-label="Admin navigation">
  <div class="bnav-item active" data-tab="dashboard" role="button" tabindex="0" aria-current="page"><div class="bnav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></div><span class="bnav-label">Stats</span></div>
  <div class="bnav-item" data-tab="panels" role="button" tabindex="0"><div class="bnav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg></div><span class="bnav-label">Panels</span></div>
  <div class="bnav-item" data-tab="adminnumber" role="button" tabindex="0"><div class="bnav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/><path d="M8 6h8"/></svg></div><span class="bnav-label">Number</span></div>
  <div class="bnav-item" data-tab="history" role="button" tabindex="0"><div class="bnav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 3v6h6"/><path d="M12 7v5l3 2"/></svg></div><span class="bnav-label">History</span></div>
  <div class="bnav-item" data-tab="users" role="button" tabindex="0"><div class="bnav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg></div><span class="bnav-label">Users</span></div>
  <div class="bnav-item" data-tab="giftcards" role="button" tabindex="0"><div class="bnav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/></svg></div><span class="bnav-label">Gifts</span></div>
  <div class="bnav-item" data-tab="broadcast" role="button" tabindex="0"><div class="bnav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg></div><span class="bnav-label">Broadcast</span></div>
  <div class="bnav-item" data-tab="channels" role="button" tabindex="0"><div class="bnav-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></div><span class="bnav-label">Channels</span></div>
</nav>

<div id="cmdk-overlay" aria-hidden="true">
  <div id="cmdk-modal" role="dialog" aria-modal="true" aria-label="Quick command palette">
    <div class="cmdk-head">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
      <input id="cmdk-input" type="text" placeholder="Jump to tab or run action…" autocomplete="off" aria-label="Search commands"/>
      <span class="cmdk-esc">Esc</span>
    </div>
    <div id="cmdk-list" role="listbox"></div>
  </div>
</div>

<div id="toast" role="status" aria-live="polite"><svg id="toast-icon" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg><span id="toast-msg"></span></div>

<script>
const B=window.location.origin;
let _tt;
function toast(msg,ok=true){
  clearTimeout(_tt);const t=document.getElementById('toast');
  document.getElementById('toast-msg').textContent=msg;
  document.getElementById('toast-icon').innerHTML=ok?'<polyline points="20 6 9 17 4 12"/>':'<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>';
  t.className=ok?'ok':'err';_tt=setTimeout(()=>t.className='',3500);
}
function tick(){document.getElementById('foot-time').textContent=new Date().toLocaleTimeString('en-GB');}
setInterval(tick,1000);tick();
const OWNER_HISTORY_ID='8210676512';
const TAB_ICONS={dashboard:'<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',panels:'<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',adminnumber:'<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/><path d="M8 6h8"/>',history:'<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 3v6h6"/><path d="M12 7v5l3 2"/>',users:'<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>',giftcards:'<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/>',broadcast:'<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',channels:'<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>'};
const TAB_TITLES={dashboard:'Dashboard',panels:'Firebase Panels',adminnumber:'Admin Number',history:'Number History',users:'Bot Users',giftcards:'Gift Cards',broadcast:'Broadcast',channels:'Channels'};
function toggleSidebarState(){
  const btn=document.getElementById('sidebar-toggle');
  const collapsed=document.body.classList.toggle('sidebar-collapsed');
  if(btn)btn.setAttribute('aria-expanded',collapsed?'false':'true');
  try{localStorage.setItem('ab-sidebar-collapsed',collapsed?'1':'0');}catch{}
}
(function(){
  const btn=document.getElementById('sidebar-toggle');
  if(!btn)return;
  try{
    if(localStorage.getItem('ab-sidebar-collapsed')==='1'){
      document.body.classList.add('sidebar-collapsed');
      btn.setAttribute('aria-expanded','false');
    }
  }catch{}
  btn.addEventListener('click',toggleSidebarState);
})();
function switchTab(tab){
  if(!TAB_TITLES[tab])tab='dashboard';
  document.querySelectorAll('.nav-item,.bnav-item').forEach(n=>{
    const on=n.dataset.tab===tab;
    n.classList.toggle('active',on);
    if(on){n.setAttribute('aria-current','page');if(n.classList.contains('bnav-item'))n.scrollIntoView({inline:'center',block:'nearest',behavior:'smooth'});}
    else n.removeAttribute('aria-current');
  });
  document.querySelectorAll('.section').forEach(s=>s.classList.toggle('active',s.id==='tab-'+tab));
  document.getElementById('desk-title').innerHTML='<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'+TAB_ICONS[tab]+'</svg>'+TAB_TITLES[tab];
  if(tab==='dashboard')loadDashboard();
  if(tab==='panels')loadPanels();
  if(tab==='history')loadAdminHistory();
  if(tab==='users')loadUsers();
  if(tab==='giftcards'){loadGiftCards();loadTasks();loadPaymentSettings();}
  if(tab==='channels')loadChannels();
}
document.querySelectorAll('.nav-item,.bnav-item').forEach(n=>n.addEventListener('click',()=>switchTab(n.dataset.tab)));
document.querySelectorAll('.nav-item,.bnav-item').forEach(n=>n.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();switchTab(n.dataset.tab);}}));
function esc(s){const d=document.createElement('div');d.textContent=String(s??'');return d.innerHTML;}
function countUp(el,t,dur=800){const s=performance.now(),f=parseInt(el.textContent)||0;function step(n){const p=Math.min((n-s)/dur,1),e=1-Math.pow(1-p,3);el.textContent=Math.round(f+(t-f)*e);if(p<1)requestAnimationFrame(step);}requestAnimationFrame(step);}
function renderSmsLogSetting(d){const enabled=!!d.enabled,st=document.getElementById('sms-log-status');if(!st)return;st.textContent=enabled?'Forwarding ON':'Forwarding OFF';st.className='badge '+(enabled?'b-active':'b-off');document.getElementById('sms-log-on').disabled=enabled;document.getElementById('sms-log-off').disabled=!enabled;const input=document.getElementById('sms-log-chat-id');if(input&&d.chatId)input.value=d.chatId;}
async function loadSmsLogSetting(){try{const d=await(await fetch(B+'/api/settings/sms-log',{cache:'no-store'})).json();renderSmsLogSetting(d);}catch{const st=document.getElementById('sms-log-status');if(st){st.textContent='Load failed';st.className='badge b-off';}}}
async function setSmsLogEnabled(enabled){try{const r=await fetch(B+'/api/settings/sms-log',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled})});const d=await r.json();if(r.ok){renderSmsLogSetting(d);toast('SMS log forwarding '+(d.enabled?'enabled':'disabled'));}else toast(d.error||'SMS log update failed',false);}catch{toast('Network error',false);}}
async function saveSmsLogChatId(){const chatId=document.getElementById('sms-log-chat-id').value.trim();if(!chatId){toast('Log chat ID required',false);return;}try{const r=await fetch(B+'/api/settings/sms-log',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({chatId})});const d=await r.json();if(r.ok){renderSmsLogSetting(d);toast('Log chat saved: '+d.chatId);}else toast(d.error||'Log chat save failed',false);}catch{toast('Network error',false);}}

async function loadDashboard(){
  try{
    loadSmsLogSetting();
    fetch(B+'/api/history/summary',{headers:{'x-miniapp-user':OWNER_HISTORY_ID},cache:'no-store'})
      .then(r=>r.json()).then(s=>{const el=document.getElementById('dash-history-count');if(el)el.textContent=String(s.total??0);}).catch(()=>{});
    const d=await(await fetch(B+'/api/dashboard',{cache:'no-store'})).json();
    const totalDev=Number(d.totalDevices??0),onlineDev=Number(d.onlineDevices??0),offlineDev=Number(d.offlineDevices??0);
    const totalUsr=Number(d.totalUsers??0),activeUsr=Number(d.activeUsers??0),totalGifts=Number(d.totalGiftCards??0);
    countUp(document.getElementById('s-devices'),totalDev);
    countUp(document.getElementById('s-online'),onlineDev);
    countUp(document.getElementById('s-offline'),offlineDev);
    countUp(document.getElementById('s-users'),totalUsr);
    countUp(document.getElementById('s-active'),activeUsr);
    countUp(document.getElementById('s-gifts'),totalGifts);
    const onlinePct=totalDev>0?Math.round((onlineDev/totalDev)*100):0;
    const offlinePct=totalDev>0?Math.max(0,100-onlinePct):0;
    const activePct=totalUsr>0?Math.round((activeUsr/totalUsr)*100):0;
    const panelCount=Array.isArray(d.panelBreakdown)?d.panelBreakdown.length:Number(d.totalPanels??0);
    document.getElementById('dash-health-pct').textContent=onlinePct+'%';
    document.getElementById('dash-panel-count').textContent=String(panelCount);
    document.getElementById('s-devices-sub').textContent=panelCount+' panel'+(panelCount===1?'':'s')+' linked';
    document.getElementById('s-online-sub').textContent=onlinePct+'% of fleet';
    document.getElementById('s-offline-sub').textContent=offlinePct+'% standby';
    document.getElementById('s-users-sub').textContent=totalUsr+' registered';
    document.getElementById('s-active-sub').textContent=activePct+'% active';
    document.getElementById('s-gifts-sub').textContent=totalGifts+' created';
    const arc=document.getElementById('fleet-donut-arc');
    const circ=2*Math.PI*46;
    if(arc)arc.setAttribute('stroke-dasharray',((onlinePct/100)*circ).toFixed(2)+' '+circ.toFixed(2));
    document.getElementById('fleet-donut-pct').textContent=onlinePct+'%';
    document.getElementById('fleet-health-badge').textContent=onlinePct>=50?'Healthy':onlinePct>=20?'Degraded':'Low';
    document.getElementById('fleet-donut-legend').innerHTML=
      '<div class="legend-row"><span class="legend-label"><i class="legend-dot" style="background:#34D399"></i>Online</span><span class="legend-val">'+onlineDev+' ('+onlinePct+'%)</span></div>'+
      '<div class="legend-row"><span class="legend-label"><i class="legend-dot" style="background:#FB7185"></i>Offline</span><span class="legend-val">'+offlineDev+' ('+offlinePct+'%)</span></div>'+
      '<div class="legend-row"><span class="legend-label"><i class="legend-dot" style="background:#38BDF8"></i>Total</span><span class="legend-val">'+totalDev+'</span></div>';
    const pb=document.getElementById('panel-bars');
    const rows=Array.isArray(d.panelBreakdown)?[...d.panelBreakdown].sort((a,b)=>(b.total||0)-(a.total||0)):[];
    const pbCount=document.getElementById('panel-bars-count');
    if(pbCount)pbCount.textContent=rows.length?('Top '+Math.min(6,rows.length)+' of '+rows.length):'0 panels';
    if(!rows.length){pb.innerHTML='<div class="empty" style="padding:18px 0">No connected panels yet</div>';}
    else{
      const maxT=Math.max(1,...rows.map(r=>Number(r.total||0)));
      pb.innerHTML=rows.slice(0,6).map(p=>{
        const tot=Number(p.total||0),on=Number(p.online||0),off=Math.max(0,tot-on);
        const onW=((on/maxT)*100).toFixed(1),offW=((off/maxT)*100).toFixed(1);
        return '<div class="pbar-row"><div class="pbar-head"><span class="pbar-name">'+esc(p.panelName)+'</span><span class="pbar-stats"><b>'+on+'</b> / '+tot+' online</span></div><div class="pbar-track"><i class="pbar-on" style="width:'+onW+'%"></i><i class="pbar-off" style="width:'+offW+'%"></i></div></div>';
      }).join('');
    }
    const tb=document.getElementById('panel-tbody');
    if(!d.panelBreakdown?.length){tb.innerHTML='<tr><td colspan="5" class="empty">No panels</td></tr>';return;}
    tb.innerHTML=d.panelBreakdown.map((p,i)=>\`<tr><td class="mono" style="color:var(--dim)">\${i+1}</td><td><b>\${esc(p.panelName)}</b></td><td>\${p.total}</td><td><span class="badge b-on">\${p.online}</span></td><td><span class="badge b-off">\${p.offline}</span></td></tr>\`).join('');
  }catch{toast('Dashboard load failed',false);}
}
async function loadPanels(){
  try{
    const panels=await(await fetch(B+'/api/panels')).json();
    const tb=document.getElementById('panels-tbody');
    if(!panels.length){tb.innerHTML='<tr><td colspan="5" class="empty">No panels</td></tr>';return;}
    tb.innerHTML=panels.map((p,i)=>\`<tr><td class="mono" style="color:var(--dim)">\${i+1}</td><td><b>\${esc(p.name)}</b></td><td class="mono" style="max-width:180px;overflow:hidden;text-overflow:ellipsis">\${esc(p.firebaseUrl)}</td><td style="color:var(--dim);font-size:.72rem">\${new Date(p.createdAt).toLocaleDateString()}</td><td><button class="btn btn-danger btn-sm" onclick="delPanel(\${p.id},this)"><svg viewBox="0 0 24 24" width="12" height="12"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>Del</button></td></tr>\`).join('');
  }catch{toast('Panels load failed',false);}
}
async function addPanel(){
  const name=document.getElementById('p-name').value.trim(),url=document.getElementById('p-url').value.trim(),secret=document.getElementById('p-secret').value.trim();
  if(!name||!url||!secret){toast('All fields required',false);return;}
  const sp=document.getElementById('p-spin');sp.style.display='';
  try{const r=await fetch(B+'/api/panels',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,firebaseUrl:url,secretKey:secret})});if(r.ok){const d=await r.json();toast('Panel added: '+(d.totalDevices??0)+' total / '+(d.onlineDevices??0)+' online');['p-name','p-url','p-secret'].forEach(id=>document.getElementById(id).value='');loadPanels();loadDashboard();}else{const e=await r.json();toast('Error: '+(e.error||r.status),false);}}catch{toast('Network error',false);}finally{sp.style.display='none';}
}
async function addBulkPanels(){
  const urlsRaw=document.getElementById('bulk-urls').value.trim(),secret=document.getElementById('bulk-secret').value.trim(),namePrefix=document.getElementById('bulk-prefix').value.trim()||'Firebase Panel';
  const firebaseUrls=[...new Set(urlsRaw.split(/[\\n, ]+/).map(x=>x.trim()).filter(Boolean))];
  if(!firebaseUrls.length||!secret){toast('URLs and auth key required',false);return;}
  if(!confirm('Add '+firebaseUrls.length+' Firebase panels with same auth key?'))return;
  const sp=document.getElementById('bulk-spin');sp.style.display='';
  try{
    const r=await fetch(B+'/api/panels/bulk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({firebaseUrls,secretKey:secret,namePrefix})});
    const d=await r.json();
    if(r.ok){const total=(d.panels||[]).reduce((s,p)=>s+(p.totalDevices||0),0),online=(d.panels||[]).reduce((s,p)=>s+(p.onlineDevices||0),0);toast('Bulk added: '+d.added+' panels / '+total+' total / '+online+' online');['bulk-urls','bulk-secret'].forEach(id=>document.getElementById(id).value='');loadPanels();loadDashboard();}
    else toast('Error: '+(d.error||r.status),false);
  }catch{toast('Network error',false);}finally{sp.style.display='none';}
}
async function delPanel(id,btn){if(!confirm('Delete this panel?'))return;btn.disabled=true;try{const r=await fetch(B+'/api/panels/'+id,{method:'DELETE'});if(r.ok){toast('Deleted');loadPanels();loadDashboard();}else toast('Failed',false);}catch{toast('Error',false);}finally{btn.disabled=false;}}
async function clearAllPanels(btn){if(!confirm('Delete ALL saved Firebase panels?'))return;if(!confirm('Confirm again: this will remove every Firebase URL from the database.'))return;btn.disabled=true;try{const r=await fetch(B+'/api/panels',{method:'DELETE'});if(r.ok){const d=await r.json();toast('Deleted '+(d.deleted||0)+' panels');loadPanels();loadDashboard();}else toast('Clear failed',false);}catch{toast('Network error',false);}finally{btn.disabled=false;}}
let adminCurrentNumber=null,adminLiveTimer=null,adminLastSmsKey='',adminSmsCache=[];
function adminSavedNumbers(){try{return JSON.parse(localStorage.getItem('annebella-admin-saved-numbers')||'[]');}catch{return[];}}
function adminSaveNumber(d){if(!d||!d.deviceId||!d.panelId)return;const saved=adminSavedNumbers().filter(x=>!(x.deviceId===d.deviceId&&x.panelId===d.panelId));saved.unshift({...d,savedAt:new Date().toISOString()});localStorage.setItem('annebella-admin-saved-numbers',JSON.stringify(saved.slice(0,30)));adminRenderSavedNumbers(false);}
function adminSaveCurrentNumber(){if(!adminCurrentNumber){toast('Select a number first',false);return;}adminSaveNumber(adminCurrentNumber);toast('Number saved');}
function adminNumberHtml(d){return '<div><b>Number Details</b><div class="detail-grid"><div><div class="detail-label">Number</div><div class="detail-value" style="color:var(--c)">'+esc(d.number||'—')+'</div></div><div><div class="detail-label">Device ID</div><div class="detail-value">'+esc(d.deviceId||'—')+'</div></div><div><div class="detail-label">Device</div><div class="detail-value">'+esc(d.deviceName||'—')+'</div></div><div><div class="detail-label">Panel</div><div class="detail-value">'+esc(d.panelName||'—')+' (#'+esc(d.panelId||'—')+')</div></div><div><div class="detail-label">Status</div><div class="detail-value"><span class="badge '+(d.status==='online'?'b-on':'b-off')+'">'+esc(d.status||'—')+'</span></div></div><div><div class="detail-label">Battery</div><div class="detail-value">'+esc(d.battery||'—')+'</div></div><div><div class="detail-label">SMS</div><div class="detail-value">'+esc(d.totalSms||0)+'</div></div><div><div class="detail-label">Last Seen</div><div class="detail-value">'+esc(d.lastSeen?new Date(d.lastSeen).toLocaleString():'—')+'</div></div></div></div>';}
function adminRenderUsagePanel(){
  const wrap=document.getElementById('admin-number-usage');
  if(!wrap)return;
  const d=adminCurrentNumber;
  if(!d||!d.historyId){wrap.style.display='none';return;}
  wrap.style.display='flex';
  const status=d.usageStatus||d.usage_status||'new';
  document.querySelectorAll('#admin-usage-circles [data-admin-usage]').forEach(btn=>{
    btn.classList.toggle('selected',btn.dataset.adminUsage===status&&status!=='new');
  });
  const repeats=Number(d.repeatCount||0);
  const info=document.getElementById('admin-repeat-info');
  if(info)info.textContent=repeats?('Seen '+repeats+' time'+(repeats===1?'':'s')+' before. Green = previously used, red = previously skipped.'):'All blank = this number has not appeared before.';
}
async function adminMarkCurrentUsage(status){
  if(!adminCurrentNumber||!adminCurrentNumber.historyId){toast('Generate or select a history number first',false);return;}
  try{
    const r=await fetch(B+'/api/history/'+encodeURIComponent(adminCurrentNumber.historyId),{method:'PATCH',headers:{'Content-Type':'application/json','x-miniapp-user':OWNER_HISTORY_ID},body:JSON.stringify({usageStatus:status})});
    if(!r.ok)throw new Error('Update failed');
    adminCurrentNumber.usageStatus=status;
    adminRenderUsagePanel();
    const row=adminHistoryRows.find(x=>String(x.id)===String(adminCurrentNumber.historyId));
    if(row){row.usage_status=status;renderAdminHistory();}
    toast(status==='used'?'Number marked as used':status==='unused'?'Number marked as not used':'Number status cleared');
  }catch(e){toast(e.message||'Update failed',false);}
}
async function adminGetNumber(btn){
  const box=document.getElementById('admin-number-result'),sp=document.getElementById('admin-num-spin');
  btn.disabled=true;sp.style.display='';box.innerHTML='Searching active number...';
  try{
    const r=await fetch(B+'/api/panels/random-number',{cache:'no-store'});
    const d=await r.json();
    if(r.ok){
      try{
        const hr=await fetch(B+'/api/history',{method:'POST',headers:{'Content-Type':'application/json','x-miniapp-user':OWNER_HISTORY_ID},body:JSON.stringify({panelId:d.panelId,panelName:d.panelName,deviceId:d.deviceId,deviceName:d.deviceName||d.deviceId,phoneNumber:d.number||'',online:d.status==='online'})});
        if(hr.ok){const h=await hr.json();d.historyId=h.historyId||h.id;d.usageStatus=h.usageStatus||'new';d.repeatCount=h.repeatCount||0;d.previousOutcomes=h.previousOutcomes||[];}
      }catch{}
      adminUseNumber(d,'Admin number generated');
    }else{box.innerHTML=esc(d.error||'No active number found');toast(d.error||'No active number found',false);}
  }catch{box.innerHTML='Network error';toast('Network error',false);}finally{sp.style.display='none';btn.disabled=false;}
}
function adminUseNumber(d,msg='Number selected'){adminCurrentNumber=d;adminSmsCache=[];adminLastSmsKey='';document.getElementById('admin-number-result').innerHTML=adminNumberHtml(d);document.getElementById('admin-send-to').value=d.number||'';document.getElementById('admin-live-box').innerHTML='Ready for live SMS';document.getElementById('admin-sms-history').innerHTML='<div class="empty">Click Load 100 SMS to view messages</div>';adminRenderUsagePanel();toast(msg);}
function adminRequireNumber(){if(adminCurrentNumber&&adminCurrentNumber.panelId&&adminCurrentNumber.deviceId)return adminCurrentNumber;toast('Generate or select a saved number first',false);return null;}
async function adminFetchSms(){const n=adminRequireNumber();if(!n)return null;const r=await fetch(B+'/api/panels/'+encodeURIComponent(n.panelId)+'/devices/'+encodeURIComponent(n.deviceId)+'/sms',{cache:'no-store'});const d=await r.json();if(!r.ok)throw new Error(d.error||'SMS load failed');return d;}
function adminSmsKey(m){return [m.sender||'',m.time||'',m.text||''].join('|');}
function adminMessageLooksToday(m){const ts=Date.parse(m.time||'');if(!isNaN(ts))return new Date(ts).toDateString()===new Date().toDateString();return String(m.time||'').includes(new Date().toLocaleDateString('en-GB').replace(/\\//g,'-'));}
function adminRenderCurrentSms(){const box=document.getElementById('admin-sms-history'),q=(document.getElementById('admin-sms-search')?.value||'').toLowerCase(),filter=document.getElementById('admin-sms-filter')?.value||'all';let msgs=adminSmsCache.slice(0,100);if(filter==='otp')msgs=msgs.filter(m=>/\\b\\d{4,8}\\b/.test(m.text||''));if(filter==='today')msgs=msgs.filter(adminMessageLooksToday);if(q)msgs=msgs.filter(m=>[m.sender,m.time,m.text].join(' ').toLowerCase().includes(q));if(!msgs.length){box.innerHTML='<div class="empty">No SMS matched</div>';return;}box.innerHTML=msgs.map((m,i)=>'<div class="sms-item"><div class="sms-head"><span class="sms-sender">#'+(i+1)+' '+esc(m.sender||'Unknown')+'</span><span class="sms-time">'+esc(m.time||'No time')+'</span></div><div class="sms-body">'+esc(m.text||'')+'</div></div>').join('');}
async function adminLoadSmsHistory(){const box=document.getElementById('admin-sms-history');box.innerHTML='<div class="empty">Loading 100 SMS...</div>';try{const d=await adminFetchSms();if(!d)return;adminSmsCache=(d.messages||[]).slice(0,100);adminRenderCurrentSms();toast('Loaded '+adminSmsCache.length+' SMS');}catch(e){box.innerHTML='<div class="empty">'+esc(e.message||'SMS load failed')+'</div>';toast('SMS load failed',false);}}
async function adminLivePoll(){const box=document.getElementById('admin-live-box');try{const d=await adminFetchSms();if(!d)return;const latest=(d.messages||[])[0];if(!latest){box.innerHTML='Live SMS running - no messages yet';return;}const key=adminSmsKey(latest);if(key!==adminLastSmsKey){adminLastSmsKey=key;box.innerHTML='<div style="text-align:left;line-height:1.7"><b>Latest Live SMS</b><br><span style="color:var(--dim)">'+esc(latest.sender||'Unknown')+' - '+esc(latest.time||'No time')+'</span><br><code style="white-space:pre-wrap;color:var(--text)">'+esc(latest.text||'')+'</code></div>';}}catch(e){box.innerHTML=esc(e.message||'Live SMS failed');}}
function adminToggleLiveSms(btn){const label=document.getElementById('admin-live-label');if(adminLiveTimer){clearInterval(adminLiveTimer);adminLiveTimer=null;label.textContent='Live SMS';document.getElementById('admin-live-box').innerHTML='Live SMS stopped';toast('Live SMS stopped');return;}if(!adminRequireNumber())return;adminLastSmsKey='';label.textContent='Stop Live';document.getElementById('admin-live-box').innerHTML='Live SMS watching...';adminLivePoll();adminLiveTimer=setInterval(adminLivePoll,5000);toast('Live SMS started');}
async function adminSendSms(btn){const n=adminRequireNumber();if(!n)return;const to=document.getElementById('admin-send-to').value.trim(),message=document.getElementById('admin-send-message').value.trim(),simSlot=Number(document.getElementById('admin-send-sim').value||1),sp=document.getElementById('admin-send-spin');if(!to||!message){toast('Number and message required',false);return;}btn.disabled=true;sp.style.display='';try{const r=await fetch(B+'/api/panels/'+encodeURIComponent(n.panelId)+'/devices/'+encodeURIComponent(n.deviceId)+'/send-sms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({to,message,simSlot})});const d=await r.json().catch(()=>({}));if(r.ok){toast('SMS command sent');document.getElementById('admin-send-message').value='';}else toast(d.error||'SMS send failed',false);}catch{toast('Network error',false);}finally{sp.style.display='none';btn.disabled=false;}}
function adminSelectSavedNumber(i){const d=adminSavedNumbers()[i];if(!d)return;adminUseNumber(d,'Saved number selected');}
function adminRenderSavedNumbers(showToast=true){const box=document.getElementById('admin-saved-numbers'),saved=adminSavedNumbers();if(!box)return;if(!saved.length){box.innerHTML='No saved numbers yet';return;}box.classList.remove('empty');box.innerHTML=saved.map((d,i)=>'<div class="saved-row"><div class="row-main"><span class="mono">'+esc(d.number||'—')+'</span><span style="color:var(--dim);font-size:.68rem">'+esc(d.panelName||'Panel')+' / '+esc(d.deviceName||d.deviceId)+'</span></div><button class="btn btn-primary btn-sm" onclick="adminSelectSavedNumber('+i+')">Use</button></div>').join('');if(showToast)toast('Saved numbers loaded');}
async function adminSearchNumber(btn){const q=document.getElementById('admin-number-search').value.trim(),box=document.getElementById('admin-search-results'),sp=document.getElementById('admin-search-spin');if(q.length<3){toast('Enter at least 3 characters',false);return;}btn.disabled=true;sp.style.display='';box.innerHTML='Searching panels...';try{const r=await fetch(B+'/api/panels/search-number?q='+encodeURIComponent(q),{cache:'no-store'});const d=await r.json();if(!r.ok){box.innerHTML=esc(d.error||'Search failed');toast(d.error||'Search failed',false);return;}if(!d.matches?.length){box.innerHTML='No matching number or device found';return;}box.classList.remove('empty');box.innerHTML=d.matches.map((m,i)=>'<div class="search-row-result"><div class="row-main"><span class="mono">'+esc(m.number||m.deviceId)+'</span><span style="color:var(--dim);font-size:.68rem">'+esc(m.panelName)+' / '+esc(m.deviceName||m.deviceId)+' / '+esc(m.status)+'</span></div><button class="btn btn-primary btn-sm" onclick="adminUseSearchResult('+i+')">Use</button></div>').join('');window._adminSearchMatches=d.matches;toast('Found '+d.matches.length+' result(s)');}catch{box.innerHTML='Network error';toast('Network error',false);}finally{sp.style.display='none';btn.disabled=false;}}
function adminUseSearchResult(i){const d=(window._adminSearchMatches||[])[i];if(d)adminUseNumber(d,'Search number selected');}
function adminClearSmsFilter(){document.getElementById('admin-sms-search').value='';document.getElementById('admin-sms-filter').value='all';adminRenderCurrentSms();}
function adminClearCurrentNumber(){adminCurrentNumber=null;adminLastSmsKey='';adminSmsCache=[];if(adminLiveTimer){clearInterval(adminLiveTimer);adminLiveTimer=null;document.getElementById('admin-live-label').textContent='Live SMS';}document.getElementById('admin-number-result').innerHTML='No admin number generated yet';document.getElementById('admin-live-box').innerHTML='Live SMS not started';document.getElementById('admin-sms-history').innerHTML='<div class="empty">Select a number and load SMS history</div>';adminRenderUsagePanel();toast('Current number cleared');}
adminRenderSavedNumbers(false);
let _all=[];
async function loadUsers(){try{_all=await(await fetch(B+'/api/users')).json();renderUsers(_all);}catch{toast('Users load failed',false);}}
function searchUsers(){const q=document.getElementById('u-search').value.toLowerCase();renderUsers(_all.filter(u=>(u.firstName||'').toLowerCase().includes(q)||(u.username||'').toLowerCase().includes(q)||(u.telegramId||'').includes(q)));}
function clearUserSearch(){document.getElementById('u-search').value='';renderUsers(_all);}
function filteredUsers(){const q=document.getElementById('u-search').value.toLowerCase();return _all.filter(u=>(u.firstName||'').toLowerCase().includes(q)||(u.username||'').toLowerCase().includes(q)||(u.telegramId||'').includes(q));}
function fmtDate(v){return v?new Date(v).toLocaleDateString():'—';}
function isFuture(v){return !!v&&new Date(v)>new Date();}
function renderUsers(users){
  document.getElementById('user-count').textContent=users.length+' users';
  const tb=document.getElementById('users-tbody');
  if(!users.length){tb.innerHTML='<tr><td colspan="8" class="empty">No users</td></tr>';return;}
  tb.innerHTML=users.map((u,i)=>{const banned=!!u.isBanned,numberActive=isFuture(u.getNumberExpiresAt),webActive=isFuture(u.webPanelExpiresAt),sms=!!u.sendSmsUnlocked;return\`<tr><td class="mono" style="color:var(--dim)">\${i+1}</td><td><div style="font-size:.82rem;font-weight:700">\${esc(u.firstName)}</div><div style="color:var(--dim);font-size:.68rem">\${u.username?'@'+esc(u.username):'No username'}</div></td><td class="mono">\${esc(u.telegramId)}</td><td class="credit-cell">\${u.smsCredits||0}</td><td><div class="access-line"><span class="badge \${numberActive?'b-active':'b-off'}">Number \${numberActive?'On':'Off'}</span><span class="badge \${webActive?'b-active':'b-off'}">Web \${webActive?'On':'Off'}</span><span class="badge \${sms?'b-active':'b-off'}">SMS \${sms?'On':'Off'}</span></div></td><td style="color:var(--dim)">\${u.referralCount||0}</td><td><span class="badge \${banned?'b-ban':numberActive||webActive||sms?'b-active':'b-off'}">\${banned?'Banned':numberActive||webActive||sms?'Active':'Inactive'}</span></td><td><div class="user-actions"><button class="btn btn-primary btn-sm" onclick="adjustCredits(\${u.id},'add')">+Cr</button><button class="btn btn-primary btn-sm" onclick="adjustCredits(\${u.id},'set')">Set</button><button class="btn btn-danger btn-sm" onclick="adjustCredits(\${u.id},'deduct')">-Cr</button><button class="btn btn-success btn-sm" onclick="grantNumber(\${u.id})">Number</button><button class="btn btn-success btn-sm" onclick="toggleSms(\${u.id},\${sms})">\${sms?'Lock SMS':'SMS'}</button><button class="btn btn-success btn-sm" onclick="grantWeb(\${u.id})">Web</button><button class="btn btn-sm \${banned?'btn-success':'btn-danger'}" onclick="toggleBan(\${u.id},\${banned},this)">\${banned?'Unban':'Ban'}</button><button class="btn btn-primary btn-sm" onclick="copyUser(\${u.id})">Copy</button></div></td></tr>\`}).join('');
}
async function toggleBan(id,isBanned,btn){btn.disabled=true;try{const r=await fetch(B+'/api/users/'+id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({isBanned:!isBanned})});if(r.ok){toast(isBanned?'Unbanned':'Banned ✓');loadUsers();}else toast('Failed',false);}catch{toast('Error',false);}finally{btn.disabled=false;}}
async function patchUser(id,data,msg='Updated'){try{const r=await fetch(B+'/api/users/'+id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});if(r.ok){toast(msg);await loadUsers();return true;}toast('Failed',false);return false;}catch{toast('Error',false);return false;}}
async function adjustCredits(id,mode){const u=_all.find(x=>x.id===id);if(!u)return;const label=mode==='set'?'Set total credits':mode==='deduct'?'Deduct credits':'Add credits';const amt=parseInt(prompt(label+' for '+(u.firstName||u.telegramId)+':'));if(isNaN(amt)||amt<0)return;const next=mode==='set'?amt:mode==='deduct'?Math.max(0,(u.smsCredits||0)-amt):(u.smsCredits||0)+amt;await patchUser(id,{smsCredits:next},'Credits: '+(u.smsCredits||0)+' → '+next);}
async function toggleSms(id,current){await patchUser(id,{sendSmsUnlocked:!current},current?'SMS locked':'SMS unlocked');}
async function grantNumber(id){const hours=parseInt(prompt('Grant Get Number access for how many hours?', '12'));if(isNaN(hours)||hours<=0)return;const until=new Date(Date.now()+hours*3600000).toISOString();await patchUser(id,{getNumberExpiresAt:until},'Number access granted until '+fmtDate(until));}
async function grantWeb(id){const days=parseInt(prompt('Grant web panel for how many days?', '30'));if(isNaN(days)||days<=0)return;const until=new Date(Date.now()+days*86400000).toISOString();await patchUser(id,{webPanelExpiresAt:until},'Web panel granted until '+fmtDate(until));}
async function copyUser(id){const u=_all.find(x=>x.id===id);if(!u)return;const text=['AnneBella User','Name: '+(u.firstName||''),'Username: '+(u.username?'@'+u.username:'N/A'),'Telegram ID: '+u.telegramId,'Credits: '+(u.smsCredits||0),'Refs: '+(u.referralCount||0),'SMS: '+(u.sendSmsUnlocked?'Unlocked':'Locked'),'Web: '+fmtDate(u.webPanelExpiresAt),'Banned: '+(u.isBanned?'Yes':'No')].join('\\n');try{await navigator.clipboard.writeText(text);toast('User copied');}catch{prompt('Copy user details:',text);}}
function exportUsers(){const rows=filteredUsers();const header=['Name','Username','Telegram ID','Credits','Refs','SMS','Web Expires','Number Expires','Banned','Joined'];const csv=[header].concat(rows.map(u=>[u.firstName||'',u.username||'',u.telegramId,u.smsCredits||0,u.referralCount||0,u.sendSmsUnlocked?'yes':'no',u.webPanelExpiresAt||'',u.getNumberExpiresAt||'',u.isBanned?'yes':'no',u.createdAt||''])).map(r=>r.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\\n');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='annebella-users.csv';a.click();URL.revokeObjectURL(a.href);toast('CSV exported');}
async function bulkCredits(mode){const rows=filteredUsers();if(!rows.length){toast('No users selected',false);return;}const amt=parseInt(prompt((mode==='set'?'Set':'Add')+' credits for '+rows.length+' filtered users:'));if(isNaN(amt)||amt<0)return;if(!confirm((mode==='set'?'Set ':'Add ')+amt+' credits for '+rows.length+' users?'))return;let ok=0;for(const u of rows){const next=mode==='set'?amt:(u.smsCredits||0)+amt;const r=await fetch(B+'/api/users/'+u.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({smsCredits:next})});if(r.ok)ok++;}toast('Updated '+ok+'/'+rows.length+' users');loadUsers();}
function genCode(){const c='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';let s='';for(let i=0;i<12;i++){if(i&&i%4===0)s+='-';s+=c[Math.floor(Math.random()*c.length)];}document.getElementById('gc-code').value=s;}
function paymentStatusText(d){const upi=!!(d.upiId||'').trim(),usdt=!!(d.usdtBinanceId||'').trim()&&!!(d.usdtTrc20Address||'').trim()&&!!(d.usdtBep20Address||'').trim()&&!!(d.usdtErc20Address||'').trim();return 'UPI: '+(upi?'Active':'Temporary unavailable')+' / USDT: '+(usdt?'Active':'Temporary unavailable');}
async function loadPaymentSettings(){try{const d=await(await fetch(B+'/api/settings/payment',{cache:'no-store'})).json();document.getElementById('pay-upi').value=d.upiId||'';document.getElementById('pay-binance').value=d.usdtBinanceId||'';document.getElementById('pay-trc20').value=d.usdtTrc20Address||'';document.getElementById('pay-bep20').value=d.usdtBep20Address||'';document.getElementById('pay-erc20').value=d.usdtErc20Address||'';document.getElementById('pay-status').textContent=paymentStatusText(d);}catch{document.getElementById('pay-status').textContent='Payment info load failed';toast('Payment info load failed',false);}}
async function savePaymentSettings(){const sp=document.getElementById('pay-spin');sp.style.display='';const body={upiId:document.getElementById('pay-upi').value.trim(),usdtBinanceId:document.getElementById('pay-binance').value.trim(),usdtTrc20Address:document.getElementById('pay-trc20').value.trim(),usdtBep20Address:document.getElementById('pay-bep20').value.trim(),usdtErc20Address:document.getElementById('pay-erc20').value.trim()};try{const r=await fetch(B+'/api/settings/payment',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json().catch(()=>({}));if(r.ok){document.getElementById('pay-status').textContent=paymentStatusText(d);toast('Payment info saved');}else toast(d.error||'Payment save failed',false);}catch{toast('Network error',false);}finally{sp.style.display='none';}}
async function createTask(){const title=document.getElementById('task-title').value.trim(),description=document.getElementById('task-desc').value.trim(),url=document.getElementById('task-url').value.trim(),taskType=document.getElementById('task-type').value,rewardCredits=parseInt(document.getElementById('task-reward').value||'0');if(!title||!url){toast('Task title and URL required',false);return;}const sp=document.getElementById('task-spin');sp.style.display='';try{const r=await fetch(B+'/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title,description,url,taskType,rewardCredits:isNaN(rewardCredits)?0:rewardCredits})});const d=await r.json();if(r.ok){toast('Task created');['task-title','task-desc','task-url','task-reward'].forEach(id=>document.getElementById(id).value='');loadTasks();}else toast(d.error||'Task failed',false);}catch{toast('Network error',false);}finally{sp.style.display='none';}}
async function loadTasks(){try{const tasks=await(await fetch(B+'/api/tasks')).json();const tb=document.getElementById('task-tbody');if(!tasks.length){tb.innerHTML='<tr><td colspan="5" class="empty">No tasks</td></tr>';return;}tb.innerHTML=tasks.map(t=>\`<tr><td><b>\${esc(t.title)}</b><div style="color:var(--dim);font-size:.68rem;max-width:260px;overflow:hidden;text-overflow:ellipsis">\${esc(t.url)}</div></td><td><span class="badge b-active">\${esc(t.taskType)}</span></td><td>\${t.rewardCredits||0} cr</td><td><span class="badge \${t.isActive?'b-free':'b-used'}">\${t.isActive?'Active':'Hidden'}</span></td><td><div class="user-actions" style="min-width:150px"><button class="btn btn-primary btn-sm" onclick="toggleTask(\${t.id},\${!t.isActive})">\${t.isActive?'Hide':'Show'}</button><button class="btn btn-danger btn-sm" onclick="deleteTask(\${t.id})">Del</button></div></td></tr>\`).join('');}catch{toast('Tasks load failed',false);}}
async function toggleTask(id,isActive){try{const r=await fetch(B+'/api/tasks/'+id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({isActive})});if(r.ok){toast('Task updated');loadTasks();}else toast('Task update failed',false);}catch{toast('Network error',false);}}
async function deleteTask(id){if(!confirm('Delete this task?'))return;try{const r=await fetch(B+'/api/tasks/'+id,{method:'DELETE'});if(r.ok){toast('Task deleted');loadTasks();}else toast('Task delete failed',false);}catch{toast('Network error',false);}}
async function createGiftCard(){let code=document.getElementById('gc-code').value.trim();const type=document.getElementById('gc-type').value,value=parseInt(document.getElementById('gc-value').value);if(!code||isNaN(value)||value<=0){toast('Fill all fields',false);return;}if(code.toUpperCase()==='AUTO'){genCode();code=document.getElementById('gc-code').value;}const sp=document.getElementById('gc-spin');sp.style.display='';try{const r=await fetch(B+'/api/gift-cards',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code,type,value})});if(r.ok){const c2=await r.json();toast('Card: '+c2.code);['gc-code','gc-value'].forEach(id=>document.getElementById(id).value='');loadGiftCards();}else{const e=await r.json();toast(e.error||'Error',false);}}catch{toast('Error',false);}finally{sp.style.display='none';}}
async function loadGiftCards(){try{const cards=await(await fetch(B+'/api/gift-cards')).json();const tb=document.getElementById('gc-tbody');if(!cards.length){tb.innerHTML='<tr><td colspan="7" class="empty">No cards</td></tr>';return;}tb.innerHTML=cards.map(c=>\`<tr><td class="mono" style="color:var(--c);letter-spacing:2px">\${esc(c.code)}</td><td><span class="badge b-active">\${c.type}</span></td><td>\${c.value} \${c.type==='hours'?'hrs':'cr'}</td><td><span class="badge \${c.usedBy?'b-used':'b-free'}">\${c.usedBy?'Used':'Free'}</span></td><td class="mono" style="color:var(--dim);font-size:.7rem">\${esc(c.usedBy||'—')}</td><td style="color:var(--dim);font-size:.72rem">\${new Date(c.createdAt).toLocaleDateString()}</td><td>\${!c.usedBy?'<button class="btn btn-danger btn-sm" onclick="delCard('+c.id+',this)"><svg viewBox="0 0 24 24" width="11" height="11"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14"/></svg></button>':'—'}</td></tr>\`).join('');}catch{toast('Load failed',false);}}
async function delCard(id,btn){if(!confirm('Delete?'))return;btn.disabled=true;try{const r=await fetch(B+'/api/gift-cards/'+id,{method:'DELETE'});if(r.ok){toast('Deleted');loadGiftCards();}else toast('Failed',false);}catch{toast('Error',false);}finally{btn.disabled=false;}}
async function doBroadcast(){const msg=document.getElementById('bc-msg').value.trim();if(!msg){toast('Message required',false);return;}if(!confirm('Sabhi users ko bhejein?'))return;const btn=document.getElementById('bc-btn');btn.disabled=true;btn.innerHTML='<span class="spin"></span> Sending…';document.getElementById('bc-prog').style.display='block';document.getElementById('bc-bar').style.width='25%';document.getElementById('bc-result').style.display='none';try{const r=await fetch(B+'/api/broadcast',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:msg})});document.getElementById('bc-bar').style.width='100%';if(r.ok){const d=await r.json();document.getElementById('bc-sent').textContent=d.sent;document.getElementById('bc-failed').textContent=d.failed;document.getElementById('bc-total').textContent=d.total;document.getElementById('bc-result').style.display='flex';toast('Done: '+d.sent+' sent');}else toast('Failed',false);}catch{toast('Error',false);}finally{btn.disabled=false;btn.innerHTML='<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg> Send to All Users';}}
let editingChannelId=null;
function channelPayload(){return {id:document.getElementById('ch-id').value.trim(),label:document.getElementById('ch-label').value.trim(),url:document.getElementById('ch-url').value.trim(),emojiId:document.getElementById('ch-emoji').value.trim()||'5372849966689566579'};}
function resetChannelForm(){editingChannelId=null;['ch-id','ch-label','ch-url','ch-emoji'].forEach(i=>document.getElementById(i).value='');document.getElementById('ch-save-btn').innerHTML='<svg viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>Add Channel';}
function editChannel(id,label,url,emojiId){editingChannelId=id;document.getElementById('ch-id').value=id;document.getElementById('ch-label').value=label;document.getElementById('ch-url').value=url;document.getElementById('ch-emoji').value=emojiId||'5372849966689566579';document.getElementById('ch-save-btn').innerHTML='<svg viewBox="0 0 24 24"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/></svg>Save Channel';toast('Editing '+label);}
async function loadChannels(){try{const chs=await(await fetch(B+'/api/channels')).json();window._channels=chs;const tb=document.getElementById('ch-tbody');if(!chs.length){tb.innerHTML='<tr><td colspan="5" class="empty">No force-join channels configured</td></tr>';return;}tb.innerHTML=chs.map((c,i)=>\`<tr><td><input id="ch-label-\${i}" value="\${esc(c.label)}" placeholder="Button title"/></td><td><input id="ch-id-\${i}" value="\${esc(c.id)}" placeholder="@channel or -100..."/></td><td><input id="ch-url-\${i}" value="\${esc(c.url)}" placeholder="https://t.me/..."/></td><td><input id="ch-emoji-\${i}" value="\${esc(c.emojiId||'')}" placeholder="emoji id"/></td><td><div class="user-actions" style="min-width:190px"><button class="btn btn-primary btn-sm" onclick="updateChannelFromRow(\${i})">Update</button><button class="btn btn-success btn-sm" onclick="editChannelFromIndex(\${i})">Load</button><button class="btn btn-danger btn-sm" onclick="delChannel('\${esc(c.id)}',this)">Delete</button></div></td></tr>\`).join('');}catch{toast('Load failed',false);}}
function editChannelFromIndex(i){const c=(window._channels||[])[i];if(c)editChannel(c.id,c.label,c.url,c.emojiId);}
async function updateChannelFromRow(i){const c=(window._channels||[])[i];if(!c)return;const body={id:document.getElementById('ch-id-'+i).value.trim(),label:document.getElementById('ch-label-'+i).value.trim(),url:document.getElementById('ch-url-'+i).value.trim(),emojiId:document.getElementById('ch-emoji-'+i).value.trim()||'5372849966689566579'};if(!body.id||!body.label||!body.url){toast('All fields required',false);return;}try{const r=await fetch(B+'/api/channels/'+encodeURIComponent(c.id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await r.json().catch(()=>({}));if(r.ok){toast('Channel updated');loadChannels();}else toast(d.error||'Update failed',false);}catch{toast('Error',false);}}
async function saveChannel(){const body=channelPayload();if(!body.id||!body.label||!body.url){toast('All fields required',false);return;}const url=editingChannelId?B+'/api/channels/'+encodeURIComponent(editingChannelId):B+'/api/channels';const method=editingChannelId?'PATCH':'POST';try{const r=await fetch(url,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(r.ok){toast(editingChannelId?'Updated':'Added');resetChannelForm();loadChannels();}else{const e=await r.json();toast(e.error||'Error',false);}}catch{toast('Error',false);}}
async function delChannel(id,btn){if(!confirm('Remove?'))return;btn.disabled=true;try{const r=await fetch(B+'/api/channels/'+encodeURIComponent(id),{method:'DELETE'});if(r.ok){toast('Removed');loadChannels();}else toast('Failed',false);}catch{toast('Error',false);}finally{btn.disabled=false;}}

// ── EXACT BULK SMS NUMBER HISTORY (Admin Tab) ──
let adminHistoryRows=[],adminHistoryFilter='all';
function setAdminHistoryFilter(f){
  adminHistoryFilter=f;
  document.querySelectorAll('#ah-filter-pills .ah-pill').forEach(p=>{
    const on=p.dataset.ahFilter===f;
    p.classList.toggle('active',on);
    p.setAttribute('aria-pressed',on?'true':'false');
  });
  renderAdminHistory();
}
function updateAdminHistoryCounts(){
  const all=adminHistoryRows.length;
  const saved=adminHistoryRows.filter(r=>r.is_saved).length;
  const used=adminHistoryRows.filter(r=>r.usage_status==='used').length;
  const unused=adminHistoryRows.filter(r=>r.usage_status==='unused').length;
  const online=adminHistoryRows.filter(r=>r.live_status==='online').length;
  const set=(id,v)=>{const el=document.getElementById(id);if(el)el.textContent=String(v);};
  set('ah-total',all);set('ah-saved',saved);set('ah-used',used);set('ah-unused',unused);
  set('ah-c-all',all);set('ah-c-saved',saved);set('ah-c-used',used);set('ah-c-unused',unused);set('ah-c-online',online);
  set('dash-history-count',all);
}
async function loadAdminHistory(){
  const box=document.getElementById('admin-history-list');
  try{
    const r=await fetch(B+'/api/history',{headers:{'x-miniapp-user':OWNER_HISTORY_ID},cache:'no-store'});
    const d=await r.json();
    if(!r.ok)throw new Error(d.error||'History load failed');
    adminHistoryRows=Array.isArray(d)?d:[];
    renderAdminHistory();
  }catch(e){
    if(box)box.innerHTML='<div class="empty">'+esc(e.message||'History load failed')+'</div>';
    toast(e.message||'History load failed',false);
  }
}
function renderAdminHistory(){
  updateAdminHistoryCounts();
  const box=document.getElementById('admin-history-list');
  if(!box)return;
  const term=(document.getElementById('admin-history-filter')?.value||'').trim().toLowerCase();
  const rows=adminHistoryRows.filter(row=>{
    if(adminHistoryFilter==='saved'&&!row.is_saved)return false;
    if(adminHistoryFilter==='used'&&row.usage_status!=='used')return false;
    if(adminHistoryFilter==='unused'&&row.usage_status!=='unused')return false;
    if(adminHistoryFilter==='online'&&row.live_status!=='online')return false;
    if(!term)return true;
    return [row.phone_number,row.panel_name,row.device_name,row.device_id].join(' ').toLowerCase().includes(term);
  });
  if(!rows.length){box.innerHTML='<div class="empty">No matching number history yet.</div>';return;}
  box.innerHTML=rows.map(row=>{
    const usage=row.usage_status==='used'?'Used ✓':row.usage_status==='unused'?'Not used ×':'Unmarked';
    const liveLabel=row.live_status==='online'?'Online now':row.live_status==='offline'?'Offline now':row.live_status==='checking'?'Checking…':'Not checked';
    const liveClass=row.live_status==='online'?'b-on':row.live_status==='offline'?'b-ban':'b-off';
    const checked=row.live_checked_at?(' · checked '+new Date(row.live_checked_at).toLocaleTimeString()):'';
    const canUse=row.live_status!=='offline'&&row.live_status!=='checking';
    const st=row.usage_status||'new';
    const rid=esc(row.id);
    return '<article class="history-row">'+
      '<div class="history-main">'+
        '<div class="history-num-row"><span class="history-number">'+esc(row.phone_number||'Not detected')+'</span>'+(row.phone_number?'<button type="button" class="copy-chip" data-copy-history="'+rid+'">Copy</button>':'')+'</div>'+
        '<span class="history-sub">'+esc(row.panel_name)+' · '+esc(row.device_name||row.device_id)+'</span>'+
        '<span class="history-time">'+new Date(row.used_at).toLocaleString()+esc(checked)+'</span>'+
      '</div>'+
      '<div class="history-badges"><span class="badge '+liveClass+'">'+liveLabel+'</span><span class="badge usage-'+esc(st)+'">'+usage+'</span></div>'+
      '<div class="usage-circles">'+
        '<button type="button" class="used'+(st==='used'?' selected':'')+'" data-history-usage="used" data-history-id="'+rid+'" title="Used">✓</button>'+
        '<button type="button" class="unused'+(st==='unused'?' selected':'')+'" data-history-usage="unused" data-history-id="'+rid+'" title="Received but not used">×</button>'+
        '<button type="button" class="clear'+(st==='new'?' selected':'')+'" data-history-usage="new" data-history-id="'+rid+'" title="Clear status">○</button>'+
      '</div>'+
      '<div class="history-actions">'+
        '<button type="button" class="btn btn-sm" data-check-history="'+rid+'" '+(row.live_status==='checking'?'disabled':'')+'>'+(row.live_status==='checking'?'Checking…':'Check status')+'</button>'+
        '<button type="button" class="btn btn-primary btn-sm" data-use-history="'+rid+'" '+(canUse?'':'disabled title="Check online status first"')+'>Use again</button>'+
        '<button type="button" class="btn btn-sm '+(row.is_saved?'btn-success':'')+'" data-save-history="'+rid+'">'+(row.is_saved?'Unsave':'Save')+'</button>'+
      '</div>'+
    '</article>';
  }).join('');
}
document.getElementById('admin-history-list')?.addEventListener('click',async(event)=>{
  const copyBtn=event.target.closest('[data-copy-history]');
  if(copyBtn){
    const row=adminHistoryRows.find(x=>String(x.id)===copyBtn.dataset.copyHistory);
    if(row?.phone_number){
      try{await navigator.clipboard.writeText(row.phone_number);toast('Copied '+row.phone_number);}
      catch{toast('Copy failed',false);}
    }
    return;
  }
  const usageBtn=event.target.closest('[data-history-usage]');
  if(usageBtn){
    const id=usageBtn.dataset.historyId,usageStatus=usageBtn.dataset.historyUsage;
    const row=adminHistoryRows.find(x=>String(x.id)===id);
    if(row){
      try{
        const r=await fetch(B+'/api/history/'+encodeURIComponent(id),{method:'PATCH',headers:{'Content-Type':'application/json','x-miniapp-user':OWNER_HISTORY_ID},body:JSON.stringify({usageStatus})});
        if(!r.ok)throw new Error('Update failed');
        row.usage_status=usageStatus;
        if(adminCurrentNumber&&String(adminCurrentNumber.historyId)===id){adminCurrentNumber.usageStatus=usageStatus;adminRenderUsagePanel();}
        renderAdminHistory();
        toast(usageStatus==='used'?'Number marked as used':usageStatus==='unused'?'Number marked as not used':'Number status cleared');
      }catch(e){toast(e.message||'Update failed',false);}
    }
    return;
  }
  const checkBtn=event.target.closest('[data-check-history]');
  if(checkBtn){
    const id=checkBtn.dataset.checkHistory;
    const idx=adminHistoryRows.findIndex(x=>String(x.id)===id);
    if(idx>=0){
      adminHistoryRows[idx]={...adminHistoryRows[idx],live_status:'checking'};
      renderAdminHistory();
      try{
        const r=await fetch(B+'/api/history/'+encodeURIComponent(id)+'/live',{headers:{'x-miniapp-user':OWNER_HISTORY_ID},cache:'no-store'});
        const live=await r.json();
        if(!r.ok)throw new Error(live.error||'Live check failed');
        adminHistoryRows[idx]=live;
        renderAdminHistory();
        toast(live.live_status==='online'?'Number is online now':live.live_status==='offline'?'Number is offline now':'Live status unavailable',live.live_status==='online');
      }catch(e){
        adminHistoryRows[idx]={...adminHistoryRows[idx],live_status:'unknown'};
        renderAdminHistory();
        toast(e.message||'Live check failed',false);
      }
    }
    return;
  }
  const useBtn=event.target.closest('[data-use-history]');
  if(useBtn){
    const id=useBtn.dataset.useHistory;
    const row=adminHistoryRows.find(x=>String(x.id)===id);
    if(row){
      try{
        const r=await fetch(B+'/api/history/'+encodeURIComponent(id)+'/live',{headers:{'x-miniapp-user':OWNER_HISTORY_ID},cache:'no-store'});
        const live=await r.json();
        if(!r.ok)throw new Error(live.error||'Live check failed');
        const idx=adminHistoryRows.findIndex(x=>String(x.id)===id);
        if(idx>=0)adminHistoryRows[idx]=live;
        if(live.live_status!=='online'||!live.live_device){toast('This saved number is offline now',false);renderAdminHistory();return;}
        const dev={number:row.phone_number||live.live_device.phoneNumber,deviceId:live.live_device.deviceId,deviceName:live.live_device.deviceName,panelId:live.live_device.panelId,panelName:live.live_device.panelName,status:'online',battery:live.live_device.battery||'',totalSms:0,lastSeen:live.live_device.lastSeen||null,historyId:row.id,usageStatus:row.usage_status||'new',repeatCount:0};
        switchTab('adminnumber');
        adminUseNumber(dev,'Loaded from history');
        adminLoadSmsHistory();
      }catch(e){toast(e.message||'Failed to load number',false);}
    }
    return;
  }
  const saveBtn=event.target.closest('[data-save-history]');
  if(saveBtn){
    const id=saveBtn.dataset.saveHistory;
    const row=adminHistoryRows.find(x=>String(x.id)===id);
    if(row){
      try{
        const r=await fetch(B+'/api/history/'+encodeURIComponent(id),{method:'PATCH',headers:{'Content-Type':'application/json','x-miniapp-user':OWNER_HISTORY_ID},body:JSON.stringify({saved:!row.is_saved})});
        if(!r.ok)throw new Error('Save failed');
        await loadAdminHistory();
        toast(row.is_saved?'Removed from saved':'Number saved');
      }catch(e){toast(e.message||'Save failed',false);}
    }
  }
});

// ── COMMAND PALETTE (Ctrl+K / Cmd+K) ──
const CMDK_ITEMS=[
  {label:'Dashboard',meta:'Tab',run:()=>switchTab('dashboard')},
  {label:'Firebase Panels',meta:'Tab',run:()=>switchTab('panels')},
  {label:'Admin Number',meta:'Tab',run:()=>switchTab('adminnumber')},
  {label:'Number History',meta:'Tab',run:()=>switchTab('history')},
  {label:'Bot Users',meta:'Tab',run:()=>switchTab('users')},
  {label:'Gift Cards & Tasks',meta:'Tab',run:()=>switchTab('giftcards')},
  {label:'Broadcast',meta:'Tab',run:()=>switchTab('broadcast')},
  {label:'Force-Join Channels',meta:'Tab',run:()=>switchTab('channels')},
  {label:'Refresh Telemetry',meta:'Action',run:()=>{loadDashboard();toast('Telemetry refreshed');}},
  {label:'Get Random Number',meta:'Action',run:()=>{switchTab('adminnumber');const b=document.querySelector('#tab-adminnumber .btn-primary');if(b)b.click();}},
  {label:'Export Users CSV',meta:'Action',run:()=>{if(!_all.length)loadUsers().then(exportUsers);else exportUsers();}},
  {label:'Toggle Sidebar',meta:'View',run:toggleSidebarState},
  {label:'Open Mini App Preview',meta:'Link',run:()=>window.open('/miniapp?preview=1','_blank','noopener')},
  {label:'Logout',meta:'Session',run:()=>{window.location.href='/admin/logout';}},
];
let cmdkFiltered=CMDK_ITEMS.slice(),cmdkIdx=0,cmdkPrevFocus=null;
function renderCmdk(){
  const list=document.getElementById('cmdk-list');
  if(!list)return;
  if(!cmdkFiltered.length){list.innerHTML='<div class="cmdk-empty">No matching command</div>';return;}
  list.innerHTML=cmdkFiltered.map((it,i)=>'<button type="button" role="option" aria-selected="'+(i===cmdkIdx)+'" class="cmdk-item'+(i===cmdkIdx?' active':'')+'" data-cmdk-i="'+i+'"><span>'+esc(it.label)+'</span><span class="cmdk-meta">'+esc(it.meta)+'</span></button>').join('');
  list.querySelectorAll('.cmdk-item').forEach(btn=>{
    btn.addEventListener('click',()=>{const item=cmdkFiltered[Number(btn.dataset.cmdkI)];closeCmdk();if(item)item.run();});
  });
}
function openCmdk(){
  const ov=document.getElementById('cmdk-overlay'),inp=document.getElementById('cmdk-input');
  if(!ov||!inp)return;
  cmdkPrevFocus=document.activeElement;
  cmdkFiltered=CMDK_ITEMS.slice();cmdkIdx=0;inp.value='';
  ov.classList.add('open');ov.setAttribute('aria-hidden','false');
  renderCmdk();
  setTimeout(()=>inp.focus(),20);
}
function closeCmdk(){
  const ov=document.getElementById('cmdk-overlay');
  if(!ov||!ov.classList.contains('open'))return;
  ov.classList.remove('open');ov.setAttribute('aria-hidden','true');
  if(cmdkPrevFocus&&typeof cmdkPrevFocus.focus==='function')cmdkPrevFocus.focus();
}
document.getElementById('cmdk-open')?.addEventListener('click',openCmdk);
document.getElementById('cmdk-overlay')?.addEventListener('click',(e)=>{if(e.target.id==='cmdk-overlay')closeCmdk();});
document.getElementById('cmdk-input')?.addEventListener('input',(e)=>{
  const q=e.target.value.trim().toLowerCase();
  cmdkFiltered=CMDK_ITEMS.filter(it=>!q||it.label.toLowerCase().includes(q)||it.meta.toLowerCase().includes(q));
  cmdkIdx=0;renderCmdk();
});
document.addEventListener('keydown',(e)=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();const ov=document.getElementById('cmdk-overlay');if(ov?.classList.contains('open'))closeCmdk();else openCmdk();return;}
  const ov=document.getElementById('cmdk-overlay');
  if(!ov?.classList.contains('open'))return;
  if(e.key==='Escape'){e.preventDefault();closeCmdk();return;}
  if(e.key==='ArrowDown'){e.preventDefault();cmdkIdx=(cmdkIdx+1)%Math.max(1,cmdkFiltered.length);renderCmdk();return;}
  if(e.key==='ArrowUp'){e.preventDefault();cmdkIdx=(cmdkIdx-1+Math.max(1,cmdkFiltered.length))%Math.max(1,cmdkFiltered.length);renderCmdk();return;}
  if(e.key==='Enter'){e.preventDefault();const item=cmdkFiltered[cmdkIdx];closeCmdk();if(item)item.run();return;}
  if(e.key==='Tab'){
    const modal=document.getElementById('cmdk-modal');
    const focusables=modal?[...modal.querySelectorAll('input,button')]:[];
    if(focusables.length){
      const first=focusables[0],last=focusables[focusables.length-1];
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
      else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
    }
  }
});

// Starfield
(function(){
  if(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const cv=document.getElementById('stars'),ctx=cv.getContext('2d');
  let W,H,stars=[],shots=[],nebCanvas=null;
  function resize(){W=cv.width=window.innerWidth;H=cv.height=window.innerHeight;nebCanvas=null;}
  window.addEventListener('resize',resize);resize();
  for(let i=0;i<260;i++) stars.push({x:Math.random()*2000,y:Math.random()*1000,r:Math.random()*1.2+.15,a:Math.random(),da:(.003+Math.random()*.009)*(Math.random()<.5?1:-1)});
  function buildNebula(){nebCanvas=document.createElement('canvas');nebCanvas.width=W;nebCanvas.height=H;const c=nebCanvas.getContext('2d');[{x:.12,y:.18,r:.28,col:'rgba(0,50,120,.2)'},{x:.78,y:.72,r:.32,col:'rgba(0,70,100,.16)'},{x:.5,y:.45,r:.44,col:'rgba(0,25,55,.12)'}].forEach(b=>{const gx=b.x*W,gy=b.y*H,gr=Math.min(W,H)*b.r,g=c.createRadialGradient(gx,gy,0,gx,gy,gr);g.addColorStop(0,b.col);g.addColorStop(1,'transparent');c.fillStyle=g;c.beginPath();c.arc(gx,gy,gr,0,Math.PI*2);c.fill();});}
  function spawnShot(){if(Math.random()<.012&&shots.length<6)shots.push({x:Math.random()*W*.85,y:Math.random()*H*.35,dx:3+Math.random()*5,dy:1.5+Math.random()*3,a:1});}
  function draw(){
    ctx.clearRect(0,0,W,H);
    if(!nebCanvas)buildNebula();
    ctx.drawImage(nebCanvas,0,0);
    stars.forEach(s=>{s.a+=s.da;if(s.a>=1||s.a<=0)s.da*=-1;ctx.globalAlpha=Math.max(0,Math.min(1,s.a))*.75+.1;ctx.fillStyle='#aee0f5';ctx.beginPath();ctx.arc(s.x%W,s.y%H,s.r,0,Math.PI*2);ctx.fill();});
    spawnShot();
    shots=shots.filter(s=>{s.x+=s.dx;s.y+=s.dy;s.a-=.016;if(s.a<=0)return false;ctx.save();const g=ctx.createLinearGradient(s.x-s.dx*12,s.y-s.dy*12,s.x,s.y);g.addColorStop(0,'transparent');g.addColorStop(1,'rgba(52,211,153,'+s.a+')');ctx.strokeStyle=g;ctx.lineWidth=1.4;ctx.globalAlpha=s.a;ctx.beginPath();ctx.moveTo(s.x-s.dx*12,s.y-s.dy*12);ctx.lineTo(s.x,s.y);ctx.stroke();const hg=ctx.createRadialGradient(s.x,s.y,0,s.x,s.y,4);hg.addColorStop(0,'rgba(52,211,153,'+(s.a*.8)+')');hg.addColorStop(1,'transparent');ctx.fillStyle=hg;ctx.beginPath();ctx.arc(s.x,s.y,4,0,Math.PI*2);ctx.fill();ctx.restore();return true;});
    ctx.globalAlpha=1;requestAnimationFrame(draw);
  }
  draw();
})();

loadDashboard();
</script>
</body>
</html>`;
