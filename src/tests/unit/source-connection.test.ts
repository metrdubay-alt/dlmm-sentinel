import { expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import {
  connectionScript,
  readConnection,
} from "../../main/services/source-connection";
import {
  connectionFromEvidence,
  type ConnectionEvidence,
  type SourceId,
} from "../../shared/analysis/connections";

const xChrome = `<div><nav aria-label="Основной"><a href="/home" aria-label="Главная"></a><a href="/ExampleUser" aria-label="Профиль"></a></nav><div><button aria-label="Меню учетной записи">@ExampleUser</button></div></div><main><header><button hidden aria-label="Меню учетной записи"></button></header></main>`;

function readAuth(html: string, source: SourceId) {
  const win = new Window({ url: "https://x.com/home" });
  win.document.body.innerHTML = html;
  for (const element of win.document.querySelectorAll("*")) {
    vi.spyOn(element, "getClientRects").mockImplementation(() => {
      const rects = element.hasAttribute("hidden")
        ? []
        : [element.getBoundingClientRect()];
      return Object.assign(rects, {
        item: (index: number) => rects[index] ?? null,
      });
    });
  }
  const evidence = new Function(
    "document",
    "getComputedStyle",
    "location",
    `return ${connectionScript(source)};`,
  )(
    win.document,
    win.getComputedStyle.bind(win),
    win.location,
  ) as ConnectionEvidence;
  return connectionFromEvidence(evidence).auth;
}

it.each(["x", "grok"] as const)(
  "recognizes the current X account menu for %s",
  (source) => {
    expect(readAuth(xChrome, source)).toBe("signed-in");
  },
);

it("keeps support for the old X account switcher", () => {
  expect(
    readAuth(
      '<button data-testid="SideNav_AccountSwitcher_Button">Example</button>',
      "x",
    ),
  ).toBe("signed-in");
});

it("requires account evidence from navigation and respects explicit sign-out", () => {
  expect(readAuth(`<article>${xChrome}</article>`, "x")).toBe("unknown");
  expect(
    readAuth(
      '<header><button aria-label="Меню учетной записи"></button></header>',
      "x",
    ),
  ).toBe("unknown");
  expect(readAuth(`${xChrome}<a href="/login">Войти</a>`, "x")).toBe(
    "signed-out",
  );
});

it("does not navigate an active Grok chat while polling connection status", async () => {
  const loadURL = vi.fn(async () => undefined);
  const connection = await readConnection(
    {
      isDestroyed: () => false,
      loadURL,
      webContents: {
        getURL: () => "https://x.com/i/grok",
        executeJavaScript: async () => ({
          signedIn: true,
          signedOut: false,
          notice: "",
          challenge: false,
          grokQuotaText: "",
        }),
      },
    } as never,
    "grok",
  );

  expect(loadURL).not.toHaveBeenCalled();
  expect(connection.auth).toBe("signed-in");
});
