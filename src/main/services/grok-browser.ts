import { isGrokAccountEntry, waitForGrokPage } from "./grok-navigation";
import { readConnection } from "./source-connection";
import { randomUUID } from "node:crypto";
import type { BrowserWindow } from "electron";
import { XBrowser } from "./x-browser";
import {
  buildGrokPrompt,
  parseGrokAnswer,
  grokResultSchema,
  type GrokStatus,
  type GrokContext,
} from "../../shared/analysis/grok";
import type { WorkspaceConfig } from "../../shared/analysis/workspace";
import {
  GROK_RESPONSE_TIMEOUT_MS,
  grokResponseDeadline,
} from "../../shared/analysis/grok-timeout";
import { withOperationTimeout } from "./operation-timeout";

const GROK_PAGE_OPERATION_TIMEOUT_MS = 20_000;
const GROK_ANSWER_READ_GRACE_MS = 30_000;
const GROK_EDITORS_SCRIPT = String.raw`
 const visible=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
 const editors=[...document.querySelectorAll('textarea,[contenteditable="true"][role="textbox"][aria-label]')].filter(e=>visible(e)&&(e.matches('textarea')||/\bGrok\b/i.test(e.getAttribute('aria-label')||'')));
 const readEditor=e=>e?.matches('textarea')?e.value:e?.innerText??'';
 const editable=e=>!!e&&!e.disabled&&!e.readOnly&&e.getAttribute('aria-disabled')!=='true'&&e.getAttribute('aria-readonly')!=='true';
`;
// Only the public Grok DOM. No page globals, cookies, tokens or private endpoints.
export const GROK_STATE_SCRIPT = String.raw`(() => {
 ${GROK_EDITORS_SCRIPT}
 const buttons=[...document.querySelectorAll('button')].filter(visible);
 const label=e=>(e.getAttribute('aria-label')||e.innerText||'').trim();
 const isAnswerCopy=b=>/^(Copy|Copy text|Копировать|Копировать текст|Скопировать текст)$/i.test(label(b));
 const isPromptCopy=b=>/^(Copy message|Копировать сообщение)$/i.test(label(b));
 const copies=buttons.filter(isAnswerCopy);
 const stop=buttons.some(b=>/^(Stop|Stop generating|Stop response|Остановить|Остановить генерацию|Остановить ответ)$/i.test(label(b)));
 let answer='';let node=copies.at(-1);
 for(let i=0;node&&i<9;i++,node=node.parentElement){
  const controls=[...node.querySelectorAll('button')];
  if(controls.some(isPromptCopy)||controls.filter(isAnswerCopy).length>1)break;
  // Plain JSON can be linkified by Grok. Read the displayed text of the links
  // as part of the block; their hrefs can include adjacent JSON punctuation.
  const blocks=[...node.querySelectorAll('pre,p')]
    .filter(visible).map(e=>e.textContent.trim())
    .filter(text=>/^\{\s*"requestId"\s*:/.test(text));
  if(blocks.length===1){answer=blocks[0];break;}
  if(!answer&&(node.innerText||'').includes('{'))answer=node.textContent||'';
 }
 const body=(document.querySelector('main')||document.body).innerText||'';
 const notices=[...document.querySelectorAll('[role="alert"],[role="alertdialog"]')].filter(visible).map(e=>e.innerText).join('\n');
 let blocked='';
 if(/(?:reached|hit|exceeded).{0,60}(?:limit|quota)|rate.limit|too many requests|лимит.{0,50}(?:исчерпан|достигнут)|(?:исчерпан|достигнут).{0,50}лимит/i.test(notices)||/(?:^|\n)(?:You(?:'ve| have) (?:reached|hit)|Usage limit|Rate limit|Вы достигли|Лимит исчерпан)/i.test(body))blocked='Лимит Grok исчерпан. Повторите после восстановления лимита.';
 else if(/verify.{0,30}human|captcha|подтвердите.{0,30}человек/i.test(notices)||[...document.querySelectorAll('iframe[title]')].some(e=>visible(e)&&/captcha|challenge/i.test(e.title)))blocked='Grok требует проверку. Откройте Grok кнопкой входа и завершите её.';
 else if(!editors.length&&(/sign in|log in|войти/i.test(notices)||[...document.querySelectorAll('a[href*="/login"],a[href*="/i/flow/login"]')].some(visible)))blocked='В сессии приложения требуется вход в X. Откройте X кнопкой входа.';
 const editorReady=editors.length===1&&editable(editors[0]);
 return {editorCount:editors.length,editorReady,value:readEditor(editors[0]),copies:copies.length,stop,answer:answer.slice(0,80001),body:body.slice(0,100000),blocked};
})()`;
// Match the observed send icon inside the editor's own composer; never a page-wide arrow.
export function grokSubmitScript(prompt: string, click = true) {
  return `(() => {
    const u=new URL(location.href);if(u.origin!=="https://x.com"||u.pathname!=="/i/grok")return 'changed';
    ${GROK_EDITORS_SCRIPT}
    if(editors.length!==1||readEditor(editors[0])!==${JSON.stringify(prompt)})return 'changed';
    const editor=editors[0];if(!editable(editor))return 'pending';
    const arrow='M12 3.59l7.457 7.45-1.414 1.42L13 7.41V21h-2V7.41l-5.043 5.05-1.414-1.42L12 3.59z';
    const newArrow='m11 7.41-5 5L4.59 11 12 3.59 19.41 11 18 12.41l-5-5V20h-2z';
    let root=editor.parentElement;
    for(let depth=0;root&&depth<6;depth++,root=root.parentElement){
      if(root===document.body)break;
      const buttons=[...root.querySelectorAll('button')].filter(visible).filter(b=>{
        const label=b.getAttribute('aria-label');
        return label==='Grok something'||[...b.querySelectorAll('svg path')].some(p=>{
          const d=p.getAttribute('d');
          return d===arrow||(d===newArrow&&/^(Send|Отправить)$/i.test(label||''));
        });
      });
      if(buttons.length>1)return 'ambiguous';
      if(buttons.length===1){
        const b=buttons[0];if(b.disabled||b.getAttribute('aria-disabled')==='true')return 'pending';
        if(${JSON.stringify(click)})b.click();return ${JSON.stringify(click ? "sent" : "ready")};
      }
    }
    return 'pending';
  })()`;
}

type State = {
  editorCount: number;
  editorReady: boolean;
  value: string;
  copies: number;
  stop: boolean;
  answer: string;
  body: string;
  blocked: string;
};
export class GrokBrowser extends XBrowser {
  override connection() {
    return readConnection(this.window, "grok");
  }
  override async openAccount(parent: BrowserWindow) {
    if (this.window && !this.window.isDestroyed()) {
      const u = URL.parse(this.window.webContents.getURL());
      if (
        this.busy ||
        (u &&
          (isGrokAccountEntry(u) ||
            (u.origin === "https://x.com" && u.pathname === "/i/grok")))
      ) {
        this.window.show();
        return true;
      }
    }
    return super.openGrok(parent);
  }
  private busy = false;
  private cancelled = false;
  private state: GrokStatus = {
    target: null,
    phase: "idle",
    followingOverlap: "idle",
    startedAt: null,
    error: null,
  };
  status() {
    return { ...this.state };
  }
  setFollowingOverlap(state: GrokStatus["followingOverlap"]) {
    this.state.followingOverlap = state;
  }
  override async openGrok(parent: BrowserWindow) {
    if (this.busy) throw new Error("Анализ Grok уже выполняется.");
    return super.openGrok(parent);
  }
  cancel() {
    if (!this.busy) return false;
    this.cancelled = true;
    super.close();
    return true;
  }
  override close() {
    if (this.busy) this.cancelled = true;
    super.close();
  }
  private checkWindow(win: BrowserWindow) {
    if (this.cancelled) throw new Error("Анализ Grok отменён.");
    if (win.isDestroyed() || this.window !== win)
      throw new Error("Окно Grok закрыто. Анализ остановлен.");
  }
  private async check(win: BrowserWindow, recover?: () => Promise<unknown>) {
    await waitForGrokPage({
      url: () => win.webContents.getURL(),
      checkWindow: () => this.checkWindow(win),
      recover,
    });
  }
  private evaluate<T>(win: BrowserWindow, script: string): Promise<T> {
    return withOperationTimeout(
      win.webContents.executeJavaScript(script) as Promise<T>,
      GROK_PAGE_OPERATION_TIMEOUT_MS,
      "Страница Grok не ответила за 20 секунд. Анализ остановлен; повторите после перезагрузки Grok.",
    );
  }
  async run(
    config: WorkspaceConfig,
    parent: BrowserWindow,
    socialLinks: string[] = [],
    profileCandidates: string[] = [],
  ) {
    if (this.busy) throw new Error("Анализ Grok уже выполняется.");
    this.busy = true;
    this.cancelled = false;
    const context: GrokContext = {
      socialLinks,
      target: config.target,
      handle: config.handle,
      requestId: randomUUID(),
      startedAt: new Date().toISOString(),
      profileCandidates,
    };
    this.state = {
      target: context.target,
      phase: "opening",
      followingOverlap: "idle",
      startedAt: context.startedAt,
      error: null,
    };
    let unsentPrompt: string | null = null;
    try {
      await super.openGrok(parent, true);
      const win = this.window!;
      // Recover only before filling/sending a prompt. Never restart a submitted chat.
      let recovered = false;
      const recover = async () => {
        const before = win.webContents.getURL();
        const landing = await this.evaluate<State>(win, GROK_STATE_SCRIPT);
        if (landing.blocked) throw new Error(landing.blocked);
        this.checkWindow(win);
        // DOM inspection is asynchronous: classify any intervening navigation again.
        if (win.webContents.getURL() !== before) return;
        recovered = true;
        await super.openGrok(parent, true);
      };
      let observed: State | undefined;
      const readyUntil = Date.now() + 30000;
      while (Date.now() < readyUntil) {
        await this.check(win, recovered ? undefined : recover);
        observed = await this.evaluate<State>(win, GROK_STATE_SCRIPT);
        if (observed!.blocked) throw new Error(observed!.blocked);
        if (observed!.editorReady) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (!observed || observed.editorCount !== 1)
        throw new Error(
          "Поле Grok не найдено. Откройте Grok кнопкой входа для проверки.",
        );
      if (!observed.editorReady)
        throw new Error(
          "Поле Grok пока недоступно для ввода. Дождитесь загрузки Grok и повторите анализ.",
        );
      if (observed.copies || observed.value.trim())
        throw new Error(
          "В Grok открыт старый чат или черновик. Откройте новый чат и повторите анализ.",
        );
      await this.check(win);
      this.state.phase = "sending";
      await this.check(win);
      const prompt = buildGrokPrompt(context).replace(/\r\n?/g, "\n");
      const filled = await this.evaluate<boolean>(
        win,
        `(() => {
          if(location.origin!=='https://x.com'||location.pathname!=='/i/grok')return false;
          ${GROK_EDITORS_SCRIPT}
          const [editor]=editors;
          if(editors.length!==1||!editable(editor)||readEditor(editor).trim())return false;
          if(!editor.matches('textarea'))return true;
          const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')?.set;
          if(!setter)return false;
          setter.call(editor,${JSON.stringify(prompt)});
          editor.dispatchEvent(new Event('input',{bubbles:true}));
          return true;
        })()`,
      );
      if (!filled)
        throw new Error("Поле запроса Grok изменилось. Запрос не отправлен.");
      unsentPrompt = prompt;
      await new Promise((r) => setTimeout(r, 250));
      await this.check(win);
      observed = await this.evaluate<State>(win, GROK_STATE_SCRIPT);
      if (observed.blocked) throw new Error(observed.blocked);
      if (observed.editorReady && !observed.value.trim()) {
        const editorUrl = win.webContents.getURL();
        const focused = await this.evaluate<boolean>(
          win,
          `(() => {
            if (location.origin !== 'https://x.com' || location.pathname !== '/i/grok') return false;
            ${GROK_EDITORS_SCRIPT}
            const [editor] = editors;
            if (editors.length !== 1 || readEditor(editor).trim() || !editable(editor)) return false;
            editor.focus();
            return document.activeElement === editor && !readEditor(editor).trim();
          })()`,
        );
        this.checkWindow(win);
        if (focused && win.webContents.getURL() === editorUrl) {
          await withOperationTimeout(
            win.webContents.insertText(prompt),
            GROK_PAGE_OPERATION_TIMEOUT_MS,
            "Ввод запроса Grok не завершился вовремя.",
          );
          await this.check(win);
          observed = await this.evaluate<State>(win, GROK_STATE_SCRIPT);
        }
      }
      if (observed.blocked) throw new Error(observed.blocked);
      if (observed.value !== prompt)
        throw new Error(
          `Не удалось заполнить запрос Grok. Поле приняло ${observed.value.length} из ${prompt.length} символов. Запрос не отправлен.`,
        );
      // Poll only while no click occurred. A successful click or uncertain transport failure is never retried.
      let submitted = false;
      const sendUntil = Date.now() + 10000;
      while (Date.now() < sendUntil) {
        await this.check(win);
        observed = await this.evaluate<State>(win, GROK_STATE_SCRIPT);
        if (observed!.blocked) throw new Error(observed!.blocked);
        const outcome = await this.evaluate<string>(
          win,
          grokSubmitScript(prompt),
        );
        if (outcome === "sent") {
          submitted = true;
          unsentPrompt = null;
          break;
        }
        if (outcome === "changed" || outcome === "ambiguous") break;
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!submitted)
        throw new Error(
          "Кнопка отправки Grok недоступна. Запрос не отправлен; повторите после загрузки Grok.",
        );
      this.state.phase = "waiting";
      const submittedAt = Date.now(),
        deadline = grokResponseDeadline(submittedAt);
      let last = "",
        stableSince = 0,
        readError: string | undefined,
        conversation: string | null = null;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
        await this.check(win);
        const url = URL.parse(win.webContents.getURL());
        if (!url)
          throw new Error(
            "Окно Grok сменилось после отправки. Проверьте запрос в Grok.",
          );
        const id = url.searchParams.get("conversation");
        if (conversation && id !== conversation)
          throw new Error("Чат Grok сменился во время анализа.");
        if (id) conversation = id;
        observed = await this.evaluate<State>(win, GROK_STATE_SCRIPT);
        if (observed!.blocked) throw new Error(observed!.blocked);
        if (
          Date.now() - submittedAt > 25000 &&
          !observed!.body.includes(context.requestId)
        )
          throw new Error(
            "Grok не подтвердил отправку запроса. Повторная отправка автоматически не выполняется.",
          );
        if (observed!.answer !== last) {
          last = observed!.answer;
          stableSince = Date.now();
          readError = undefined;
        }
        if (
          observed!.copies > 0 &&
          !observed!.stop &&
          last &&
          Date.now() - stableSince >= 6000
        ) {
          if (readError) {
            if (Date.now() - stableSince >= GROK_ANSWER_READ_GRACE_MS)
              throw new Error(readError);
            continue;
          }
          let answer;
          try {
            answer = parseGrokAnswer(last, context);
          } catch (error) {
            const reason =
              error instanceof Error && !(error instanceof SyntaxError)
                ? error.message.slice(0, 350)
                : "Не удалось прочитать ответ Grok.";
            // Grok can expose the copy control before the structured answer finishes rendering.
            readError = `${reason} Откройте Grok для проверки. Сохранённые результаты не изменены.`;
            continue;
          }
          await this.check(win);
          const result = grokResultSchema.parse({
            target: context.target,
            handle: context.handle,
            requestId: context.requestId,
            observedAt: new Date().toISOString(),
            sourceUrl: win.webContents.getURL(),
            answer,
            rawText: last,
            attribution: "grok-browser",
          });
          this.state.phase = "complete";
          return result;
        }
      }
      if (readError) throw new Error(readError);
      throw new Error(
        `Grok не завершил ответ за ${GROK_RESPONSE_TIMEOUT_MS / 60000} минут. Прежний результат сохранён; Grok можно открыть кнопкой входа.`,
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Не удалось выполнить анализ Grok";
      this.state.phase = "error";
      this.state.error = message;
      throw new Error(message);
    } finally {
      if (unsentPrompt && this.window && !this.window.isDestroyed()) {
        // Remove only the exact draft inserted by this run; never touch a user's different draft.
        try {
          await this.window.webContents.executeJavaScript(`(()=>{
            const u=new URL(location.href);if(u.origin!=='https://x.com'||u.pathname!=='/i/grok')return;
            ${GROK_EDITORS_SCRIPT}
            const [editor]=editors;
            if(editors.length!==1||readEditor(editor)!==${JSON.stringify(unsentPrompt)})return;
            if(editor.matches('textarea'))Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(editor,'');
            else editor.textContent='';
            editor.dispatchEvent(new Event('input',{bubbles:true}));
          })()`);
        } catch {
          /* The source window may have closed. */
        }
      }
      if (this.window && !this.window.isDestroyed()) this.window.hide();
      this.busy = false;
    }
  }
}
