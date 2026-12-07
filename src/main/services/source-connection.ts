import type { BrowserWindow } from "electron";
import {
  connectionFromEvidence,
  unknownConnection,
  type SourceId,
  type ConnectionEvidence,
} from "../../shared/analysis/connections";
// Read rendered account controls only; never cookies, tokens, account identifiers or page globals.
export function connectionScript(source: SourceId) {
  return `(()=>{
 const source=${JSON.stringify(source)};
 const visible=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
 const externalContent=e=>!!e.closest('article,pre,code,[data-testid="tweet"],[class*="message-bubble"],[class*="smartListItem"]');
 const nodes=s=>[...document.querySelectorAll(s)].filter(e=>visible(e)&&!externalContent(e));
 const text=e=>(e?.innerText||'').trim();
 const label=e=>(e.getAttribute('aria-label')||e.innerText||'').trim();
 const controls=nodes('button,[role="button"],a');
 const signedOut=controls.some(e=>/^(sign in|log in|login|sign up \\/ log in|войти|вход|авторизация)$/i.test(label(e)))||nodes('input[autocomplete="current-password"]').length>0;
 const explicitAccount=controls.some(e=>/^(log out|logout|sign out|выйти|выход|my account|мой аккаунт)$/i.test(label(e)));
 const xAccount=location.origin==='https://x.com'&&(
  nodes('[data-testid="SideNav_AccountSwitcher_Button"]').length>0||
  (nodes('button[aria-label]').some(button=>
   !button.closest('main,[role="main"]')&&/^(account menu|меню уч[её]тной записи)$/i.test(label(button)))&&
  nodes('nav a[href],[role="navigation"] a[href]').some(link=>{
   const nav=link.closest('nav,[role="navigation"]');
   return !nav.closest('main,[role="main"]')&&/^(primary|основной)$/i.test(label(nav))&&
    /^(profile|профиль)$/i.test(label(link))&&new RegExp('^/[A-Za-z0-9_]{1,15}/?$').test(link.getAttribute('href')||'');
  }))
 );
 // Observed authenticated account controls, scoped to site chrome, never public token/profile content.
 const gmgnAccount=source==='gmgn'&&nodes('[data-sentry-component="Connect"] button').some(e=>!!e.querySelector('[data-icon="IconWallet16pxRegular"]')&&!!e.querySelector('[data-icon*="bal"],[data-icon="IconRobinhoodeth16pxS"],[data-icon="IconBaseeth10016pxS"]'));
 const moniAccount=source==='moni'&&nodes('a[class*="sideNavigation_link"][aria-label="Profile"]').length>0&&nodes('a[class*="paymentStatus_statusLink"]').length>0;
 const notice=nodes('[role="alert"],[role="alertdialog"],[role="dialog"],[class*="quota"],[class*="Quota"],[class*="limit"],[class*="Limit"]').map(e=>(e.innerText||'').slice(0,1200)).join('\\n').slice(0,8000);
 const grokQuotaText=source==='grok'?text(document.querySelector('main')||document.body).slice(0,20000):'';
 // This account usage tooltip exists in the DOM even while collapsed.
 const usageRows=source==='moni'?[...document.querySelectorAll('[class*="paymentStatus_usagePopover"] [class*="usageLimitsPopover_usageRow__"]')]:[];
 const percent=label=>{
   const rows=usageRows.filter(e=>e.querySelector('[class*="usageLimitsPopover_usageLabel"]')?.textContent?.trim()===label);
   if(rows.length!==1)return null;
   const raw=rows[0].querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow');
   if(raw===null||raw===undefined||raw.trim()==='')return null;
   const n=Number(raw);return Number.isFinite(n)&&n>=0&&n<=100?n:null;
 };
 const usage=source==='moni'?{dailyUsedPercent:percent('Daily'),weeklyUsedPercent:percent('Weekly')}:null;
 const challenge=nodes('iframe[title]').some(e=>/captcha|challenge/i.test(e.title))||/verify.{0,30}human|подтвердите.{0,30}человек/i.test(notice);
 return {signedIn:explicitAccount||gmgnAccount||moniAccount||((source==='x'||source==='grok')&&xAccount),signedOut,notice,challenge,usage,grokQuotaText};
})()`;
}
export async function readConnection(
  win: BrowserWindow | null,
  source: SourceId,
) {
  if (!win || win.isDestroyed()) return unknownConnection();
  const url = win.webContents.getURL();
  const allowed =
    source === "x"
      ? ["https://x.com"]
      : source === "grok"
        ? ["https://x.com", "https://grok.com"]
      : source === "gmgn"
        ? ["https://gmgn.ai"]
        : ["https://app.moni.ai", "https://profile.moni.ai"];
  try {
    if (!allowed.includes(new URL(url).origin))
      return { ...unknownConnection(), open: true };
    const result = (await Promise.race([
      win.webContents.executeJavaScript(connectionScript(source)),
      new Promise<never>((_, reject) => {
        const t = setTimeout(() => reject(new Error("timeout")), 2000);
        t.unref();
      }),
    ])) as ConnectionEvidence;
    if (win.isDestroyed() || win.webContents.getURL() !== url)
      return unknownConnection();
    return connectionFromEvidence(result);
  } catch {
    return { ...unknownConnection(), open: !win.isDestroyed() };
  }
}
