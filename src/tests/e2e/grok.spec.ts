import { test, expect, _electron as electron } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
test("Grok sends one prompt, saves matched response, keeps result on quota error and cancels", async () => {
  test.setTimeout(180000);
  const dir = await mkdtemp(path.join(tmpdir(), "sentinel-grok-"));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (e): e is [string, string] => e[1] !== undefined,
    ),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  env.SENTINEL_DATA_DIR = dir;
  const executablePath = process.env.SENTINEL_PACKAGED_EXE;
  const app = await electron.launch({
    args: executablePath ? [] : ["."],
    executablePath,
    env,
  });
  app.on("window", (w) => {
    w.on("pageerror", (e) => console.log("GROK PAGE ERROR", e.message));
  });
  const target = {
    chain: "sol" as const,
    address: "Edwhka1DBYNuem5Vg96C2qWj3KdGTDFtmGcDXYepump",
  };
  const install = async (
    mode:
      | "answer"
      | "limit"
      | "wait"
      | "disabled"
      | "fallback"
      | "recovery-quota"
      | "recovery-captcha"
      | "recovery-login"
      | "post-navigation",
  ) =>
    app.evaluate(async ({ session }, mode) => {
      (
        globalThis as typeof globalThis & {
          sentinelTokenFollowersReads?: number;
        }
      ).sentinelTokenFollowersReads = 0;
      const s = session.fromPartition("persist:sentinel-x");
      try {
        await s.protocol.unhandle("https");
      } catch {
        /* No previous fixture handler on first run. */
      }
      let grokLoads = 0;
      const counts = { loads: 0, sends: 0 };
      (
        globalThis as typeof globalThis & {
          grokNavigationCounts?: typeof counts;
        }
      ).grokNavigationCounts = counts;
      s.protocol.handle("https", (request) => {
        const pathname = new URL(request.url).pathname;
        if (pathname === "/fixture-send") {
          counts.sends++;
          return new Response("ok");
        }
        if (pathname === "/i/grok") counts.loads++;
        if (mode.startsWith("recovery-") && pathname === "/home")
          return new Response(
            `<main><div role="alert">${mode === "recovery-quota" ? "You have reached your usage limit" : "Verify you are human CAPTCHA"}</div></main>`,
            { headers: { "content-type": "text/html" } },
          );
        if (mode === "recovery-login" && pathname === "/i/flow/login")
          return new Response("<main>Login</main>", {
            headers: { "content-type": "text/html" },
          });
        if (mode.startsWith("recovery-") && pathname === "/i/grok")
          return new Response(
            `<script>location.replace("${mode === "recovery-login" ? "/i/flow/login" : "/home"}")</script>`,
            { headers: { "content-type": "text/html" } },
          );
        if (pathname === "/home")
          return new Response(
            '<main><p>Log in to see more public posts</p><script>setTimeout(()=>{const button=document.createElement("button");button.dataset.testid="SideNav_AccountSwitcher_Button";button.textContent="Plaskeev";const profile=document.createElement("a");profile.dataset.testid="AppTabBar_Profile_Link";profile.href="/plaskeev";profile.textContent="Profile";document.querySelector("main").append(button,profile)},350)</script></main>',
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        if (pathname === "/plaskeev")
          return new Response(
            `<main data-testid="primaryColumn"><div data-testid="UserName">Plaskeev @plaskeev</div><a href="/plaskeev/following">${mode === "fallback" ? 2 : 210} Following</a></main>`,
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        if (pathname === "/plaskeev/following")
          return new Response(
            `<main data-testid="primaryColumn">${
              mode === "fallback"
                ? '<div data-testid="UserCell"><a href="/alice">Alice</a></div><div data-testid="UserCell"><a href="/bob">Bob</a></div>'
                : Array.from(
                    { length: 210 },
                    (_, index) =>
                      `<div data-testid="UserCell"><a href="/${index === 0 ? "example" : `account${index}`}">Account</a></div>`,
                  ).join("")
            }</main>`,
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        if (pathname === "/example")
          return new Response(
            `<main data-testid="primaryColumn"><div data-testid="UserName">Example @example</div>${mode === "fallback" ? '<a href="/example/followers_you_follow"><div dir="ltr">Followed by <span>Alice</span> and <span>Bob</span></div></a>' : ""}</main>`,
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        if (pathname === "/example/followers") {
          const state = globalThis as typeof globalThis & {
            sentinelTokenFollowersReads?: number;
          };
          state.sentinelTokenFollowersReads =
            (state.sentinelTokenFollowersReads ?? 0) + 1;
          return new Response(
            '<main data-testid="primaryColumn"><div data-testid="UserName">Example @example</div><div data-testid="UserCell"><a href="/alice">Alice</a><button>Following</button></div><div data-testid="UserCell"><a href="/bob">Bob</a><button>Following</button></div><p>No more results</p></main>',
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        }
        if (pathname === "/i/grok" && mode === "answer" && ++grokLoads === 1)
          return new Response(
            '<script>location.replace("https://x.com/home")</script>',
            { headers: { "content-type": "text/html" } },
          );
        return new Response(
          mode === "limit"
            ? '<main><div role="alert">You have reached your usage limit. Try again later.</div></main>'
            : `<main>${mode === "answer" ? '<div contenteditable="true" role="textbox" aria-label="Спросить Grok (ИИ-агент)" style="min-height:32px"></div>' : '<textarea disabled readonly placeholder="Ask Grok (AI agent)"></textarea>'}<button aria-label="${mode === "answer" ? "Отправить" : "Спросить"}" disabled><svg><path d="${mode === "answer" ? "m11 7.41-5 5L4.59 11 12 3.59 19.41 11 18 12.41l-5-5V20h-2z" : "M12 3.59l7.457 7.45-1.414 1.42L13 7.41V21h-2V7.41l-5.043 5.05-1.414-1.42L12 3.59z"}"></path></svg></button><div id="chat"></div><script>
  const t=document.querySelector('textarea,[contenteditable]');
  setTimeout(()=>{t.disabled=false},1800);
  setTimeout(()=>{t.readOnly=false},2400);
  t.addEventListener('input',(event)=>{if(${JSON.stringify(mode)}==='answer'&&!event.isTrusted){t.value='';return;}if(${JSON.stringify(mode)}==='disabled')return;setTimeout(()=>{document.querySelector('button').disabled=false},1200)});
  if(${JSON.stringify(mode)}!=='answer')t.focus=()=>{throw new Error('Hidden editor must not require focus')};let sent=0;
  document.querySelector('button').addEventListener('click',()=>{sent++;document.body.dataset.sent=String(sent);const prompt=t.matches('textarea')?t.value:t.innerText;if(t.matches('textarea'))t.value='';else t.textContent='';document.querySelector('#chat').textContent=prompt;
  if(${JSON.stringify(mode)}==='post-navigation'){fetch('/fixture-send').then(()=>location.replace('/home'));return;}
  if(${JSON.stringify(mode)}==='wait')return;
  const sample=JSON.parse(prompt.split('по этой форме: ')[1].split('\\nДля каждого')[0]);
  const answer={...sample,recentActivity:{...sample.recentActivity,summary:'ДЕМО: найдено важное сообщение команды.',events:[{at:sample.recentActivity.windowEnd,text:'ДЕМО: @dev объявил запуск продукта',significance:'Назван конкретный срок запуска.',sources:['https://x.com/dev/status/456']}]},feeRecipientSupport:{summary:'ДЕМО: @recipient — 4 собственных поста за 7 дней; последний 30 сентября. Поддержка продолжается.',sources:['https://x.com/recipient/status/123']},narrativeDetails:{essence:'ДЕМО: идея и механизм комиссий',adoption:'ДЕМО: два независимых автора и проекты',momentum:'ДЕМО: интерес растёт за 7 дней'},discoveredProfile:{handle:'example',sources:['https://x.com/example/status/123']},tokenSymbol:'',description:'ДЕМО-ДАННЫЕ: найден независимый интерес',greenFlags:[{text:'ДЕМО: команда публикует обновления',sources:['https://x.com/example/status/123']}],score:62,scoreReason:'Оценка Grok по тестовым источникам',narrative:'stable',sources:['https://x.com/example/status/123'],redFlags:[{text:'ДЕМО: профиль не подтвержден',sources:[]},{text:'3% transfer tax на все трансферы $WOW',sources:['https://example.com/fee']},{text:'ДЕМО: повторяющиеся промо-посты',sources:['https://x.com/example/status/123']}]};
  const block=document.createElement('div');const content=document.createElement(${JSON.stringify(mode === "answer" ? "p" : "pre")});block.append(content);const actions=document.createElement('div');actions.innerHTML='<button aria-label="${mode === "answer" ? "Копировать" : "Copy text"}">Copy</button><button aria-label="Regenerate">Regenerate</button>';block.append(actions);document.querySelector('#chat').append(block);
  if(${JSON.stringify(mode)}==='answer')block.insertAdjacentHTML('afterbegin','<div aria-hidden="true">JSON {}</div>');
  const finish=()=>{content.textContent=JSON.stringify(answer);content.innerHTML=content.innerHTML.replace('независимый интерес','независимый <span style="display:block">интерес</span>').replace(/https:\\/\\/x.com\\/example\\/status\\/123/g,'<a href="https://x.com/example/status/123">https://x.com/example/status/123</a>')};
  if(${JSON.stringify(mode)}==='answer'){content.textContent=JSON.stringify(answer).slice(0,70);setTimeout(finish,10000)}else finish();
  });</script></main>`,
          { headers: { "content-type": "text/html; charset=utf-8" } },
        );
      });
    }, mode);
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({
        response: 1,
        checkboxChecked: false,
      });
    });
    await page.evaluate(async (target) => {
      await window.sentinel.workspaceSave({
        target,
        label: "ДЕМО GROK",
        handle: null,
        monitor: false,
        intervalMinutes: 15,
      });
    }, target);
    await page.getByText("Настройки режима", { exact: true }).click();
    await page.getByLabel("Режим данных").selectOption("mock");
    await expect(page.getByLabel("Режим данных")).toBeEnabled();
    await expect(
      page.evaluate((t) => window.sentinel.grokRun(t), target),
    ).rejects.toThrow(/демо/);
    await page.getByLabel("Режим данных").selectOption("live");
    await expect(page.getByLabel("Режим данных")).toBeEnabled();
    await app.evaluate(({ session }) => {
      session
        .fromPartition("persist:sentinel-gmgn")
        .protocol.handle(
          "https",
          () =>
            new Response(
              '<div id="GlobalScrollDomId" data-sentry-component="BaseLinkView"><a href="https://x.com/weightlesswires/status/2105251378750742998">X</a><a href="https://x.com/search?q=wallet">Search</a></div>',
              { headers: { "content-type": "text/html" } },
            ),
        );
    });
    await page.evaluate((t) => window.sentinel.gmgnOpen(t), target);
    await install("answer");
    const report = await page.evaluate(
      (t) => window.sentinel.grokRun(t),
      target,
    );
    expect(report.grok?.answer.score).toBe(62);
    expect(report.grok?.followingOverlap).toMatchObject({
      state: "complete",
      followingTotal: 210,
      matchedFollowing: 2,
    });
    expect(report.grok?.answer.unknowns.join(" ")).toContain(
      "ДЕМО: профиль не подтвержден",
    );
    expect(
      report.grok?.answer.redFlags.every((f) => f.sources.length > 0),
    ).toBe(true);
    expect(report.config.handle).toBe("example");
    expect(report.config.label).toBe("ДЕМО GROK");
    const grok = app
      .windows()
      .find((w) => w.url().startsWith("https://x.com/i/grok"))!;
    expect(await grok.locator("body").getAttribute("data-sent")).toBe("1");
    await page
      .getByRole("button", { name: "Аккаунт Grok", exact: true })
      .click();
    expect(grok.url()).toMatch(/^https:\/\/x\.com\/i\/grok/);
    expect(await grok.locator("body").getAttribute("data-sent")).toBe("1");
    await expect(grok.locator("body")).toContainText(
      "https://x.com/weightlesswires/status/2105251378750742998",
    );
    await expect(grok.locator("body")).not.toContainText(
      "https://x.com/search?q=wallet",
    );
    await page.bringToFront();
    await page.getByRole("button", { name: "Архив", exact: true }).click();
    await page
      .getByRole("row")
      .filter({ hasText: "ДЕМО GROK" })
      .getByRole("button", { name: "Открыть карточку", exact: true })
      .click();
    await expect(
      page.getByText("62 / 100 · Grok", { exact: true }),
    ).toBeVisible();
    const overlapBadge = page.getByLabel("Подписки из вашей ленты", {
      exact: true,
    });
    await expect(overlapBadge).toContainText("2 / 210");
    await expect(overlapBadge).toContainText("@example");
    await expect(
      page.getByText("ДЕМО: повторяющиеся промо-посты", { exact: true }),
    ).toBeVisible();
    await expect(
      page
        .locator(".grok-analysis .amber-text")
        .filter({ hasText: "transfer tax" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Суть нарратива", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Кто подхватил", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Актуальность", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/ссылки автоматически не подтверждаются/),
    ).toHaveCount(0);
    const recentBlock = page.getByLabel(
      "Важная активность за последние 10 минут",
      { exact: true },
    );
    await expect(recentBlock.getByRole("heading")).toHaveText(
      "Важная активность за последние 10 минут",
    );
    await expect(recentBlock).toContainText("@dev объявил запуск продукта");
    await expect(recentBlock.getByRole("button")).toHaveCount(1);
    const recipientBlock = page.getByLabel("Участие получателя комиссий", {
      exact: true,
    });
    await expect(recipientBlock.getByRole("heading")).toHaveText(
      "Участие получателя комиссий",
    );
    await expect(recipientBlock).toContainText("4 собственных поста за 7 дней");
    await expect(recipientBlock.getByRole("button")).toHaveCount(1);
    await page.screenshot({
      path: "test-results/grok-result.png",
      fullPage: true,
    });
    await install("fallback");
    await page
      .getByRole("button", { name: "Обновить анализ Grok", exact: true })
      .click();
    await expect(overlapBadge).toContainText("2 / 2", { timeout: 30000 });
    await expect(
      page.getByText("Ответ Grok обновлён.", { exact: true }),
    ).toBeVisible();
    const fallbackReport = await page.evaluate(
      (t) => window.sentinel.workspaceReport(t),
      target,
    );
    expect(fallbackReport.grok?.followingOverlap).toMatchObject({
      state: "complete",
      followingTotal: 2,
      matchedFollowing: 2,
    });
    expect(
      await app.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              sentinelTokenFollowersReads?: number;
            }
          ).sentinelTokenFollowersReads,
      ),
    ).toBe(0); // A complete profile summary needs no followers-list request.
    await page.evaluate(() => window.sentinel.sourceLogin("grok"));
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().includes("/i/grok"))!
          .isVisible(),
      ),
    ).toBe(true);
    await install("limit");
    await expect(
      page.evaluate((t) => window.sentinel.grokRun(t), target),
    ).rejects.toThrow(/лимит/i);
    expect(
      (await page.evaluate((t) => window.sentinel.workspaceReport(t), target))
        .grok?.requestId,
    ).toBe(fallbackReport.grok?.requestId);
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().includes("/i/grok"))!
          .isVisible(),
      ),
    ).toBe(false);
    for (const [mode, message] of [
      ["recovery-quota", /лимит/i],
      ["recovery-captcha", /проверку/i],
      ["recovery-login", /вход/i],
      ["post-navigation", /не загрузилась/i],
    ] as const) {
      await install(mode);
      await expect(
        page.evaluate((t) => window.sentinel.grokRun(t), target),
      ).rejects.toThrow(message);
      expect(
        await app.evaluate(
          () =>
            (
              globalThis as typeof globalThis & {
                grokNavigationCounts?: { loads: number; sends: number };
              }
            ).grokNavigationCounts,
        ),
      ).toEqual({ loads: 1, sends: mode === "post-navigation" ? 1 : 0 });
      expect(
        (await page.evaluate((t) => window.sentinel.workspaceReport(t), target))
          .grok?.requestId,
      ).toBe(fallbackReport.grok?.requestId);
    }
    await install("disabled");
    await expect(
      page.evaluate((t) => window.sentinel.grokRun(t), target),
    ).rejects.toThrow(/Запрос не отправлен/);
    expect(await grok.locator("textarea").inputValue()).toBe("");
    expect(await grok.locator("body").getAttribute("data-sent")).toBeNull();
    await install("wait");
    const pending = page.evaluate(
      (t) => window.sentinel.grokRun(t).catch((e) => e.message),
      target,
    );
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.sentinel.grokStatus(undefined)))
            .phase,
      )
      .toBe("waiting");
    await expect(
      page.evaluate((t) => window.sentinel.grokRun(t), target),
    ).rejects.toThrow(/выполняется/);
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().includes("/i/grok"))!
          .isVisible(),
      ),
    ).toBe(false);
    await page.evaluate(() => window.sentinel.grokCancel(undefined));
    expect(await pending).toMatch(/отмен/i);
    expect(
      (await page.evaluate((t) => window.sentinel.workspaceReport(t), target))
        .grok?.requestId,
    ).toBe(fallbackReport.grok?.requestId);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
