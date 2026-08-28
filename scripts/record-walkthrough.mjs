/**
 * Records the console driving a real microVM through a month-end close.
 *
 * Runs end-to-end through the chat UI: open an isolated environment over a client's
 * ledger folder, lock its egress, run the vendor's reconciliation inside it, read what
 * that tool tried to reach on the network, then close the environment out through the
 * approval card. Captures video plus a still at each beat.
 *
 * Usage: node scripts/record-walkthrough.mjs <baseUrl> [outDir]
 */

import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const BASE_URL = process.argv[2];
const OUT_DIR = process.argv[3] ?? "recordings";

if (!BASE_URL) {
  console.error("usage: node scripts/record-walkthrough.mjs <baseUrl> [outDir]");
  process.exit(1);
}

/**
 * 16:9, laid out at 1280x720 CSS pixels but rasterized to a 1920x1080 file, so every
 * element lands 1.5x larger in frame and stays sharp.
 *
 * The zoom comes from the *device scale factor*, not from the video size. Playwright
 * only ever scales a captured frame DOWN to fit `recordVideo.size`; it never scales up.
 * Asking for a 1280x720 viewport in a 1920x1080 file therefore does not magnify
 * anything — it paints the page at natural size into the top-left corner and fills the
 * remaining two fifths of the frame with grey.
 *
 * So the window is sized in CSS pixels and Chromium is told to rasterize at 1.5x. With
 * `viewport: null` the page adopts that window, giving a 1280x720 layout on a 1920x1080
 * surface, which is what the recorder captures. LAYOUT x SCALE must equal VIDEO.
 */
const LAYOUT = { width: 1280, height: 720 };
const SCALE = 1.5;
const VIDEO = { width: LAYOUT.width * SCALE, height: LAYOUT.height * SCALE };

const SANDBOX_NAME = "northwind-march-close";

/**
 * The client folder to mount. Must sit under SANDBOX_WORKSPACE_ROOT or the workspace
 * allowlist refuses it. Build it with `python3 fixtures/make-ledger.py <path>`.
 */
const WORKSPACE =
  process.env.WALKTHROUGH_WORKSPACE ??
  path.join(os.homedir(), "Projects", "northwind-ledger");

/** Agent turns involve real LLM latency, image pulls, and VM boots. */
const TURN_TIMEOUT = 240_000;

const shots = [];

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(path.join(OUT_DIR, "video"), { recursive: true });
  await mkdir(path.join(OUT_DIR, "stills"), { recursive: true });

  const browser = await chromium.launch({
    args: [
      `--force-device-scale-factor=${SCALE}`,
      `--window-size=${LAYOUT.width},${LAYOUT.height}`,
    ],
  });
  const context = await browser.newContext({
    // Adopt the window rather than overriding it: an explicit viewport would reset the
    // layout to CSS pixels and drop the capture back to 1280x720. `deviceScaleFactor`
    // cannot be combined with a null viewport, which is why the scale is a launch flag.
    viewport: null,
    recordVideo: { dir: path.join(OUT_DIR, "video"), size: VIDEO },
    colorScheme: "light",
  });

  const page = await context.newPage();
  const failures = [];
  page.on("pageerror", (e) => failures.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") failures.push(`console: ${m.text().slice(0, 200)}`);
  });

  const aside = page.locator("aside.copilotKitSidebar");
  const input = aside.locator("textarea");

  let step = 0;
  const still = async (label) => {
    // Overlays can re-mount on navigation or lazily; clear before each frame.
    await stripOverlays();
    step += 1;
    const file = path.join(OUT_DIR, "stills", `${String(step).padStart(2, "0")}-${label}.png`);
    await page.screenshot({ path: file });
    shots.push(file);
    console.log(`  ▸ still: ${label}`);
  };

  /**
   * Wait for the agent to go idle.
   *
   * Critical: submitting while a run is in flight drops the pending tool result, leaving
   * a tool call with no result. Anthropic then rejects that history — and every later
   * turn in the thread — with AI_MissingToolResultsError. The app repairs this server
   * side now, but the recording should not provoke it: a dropped result means a
   * forgotten action.
   *
   * Dashboard state is NOT a completion signal — `refresh()` runs inside the tool
   * handler, well before the turn finishes. The status badge mirrors `agent.isRunning`,
   * which is the real one, and carries a test id so this never scrapes prose.
   */
  const STATUS = '[data-testid="agent-status"]';

  const isIdle = () =>
    page.evaluate(
      (sel) => /Idle/.test(document.querySelector(sel)?.textContent ?? ""),
      STATUS,
    );

  const waitForIdle = async (timeout = TURN_TIMEOUT) => {
    const deadline = Date.now() + timeout;

    // Let the run start so we don't observe the pre-submit idle state.
    await page
      .waitForFunction(
        (sel) => document.querySelector(sel)?.textContent?.includes("Working"),
        STATUS,
        { timeout: 30_000 },
      )
      .catch(() => console.log("  (note: never observed 'Working' — turn may have been fast)"));

    // `isRunning` flickers false in the gap between a tool result and the follow-up step,
    // so a single idle reading is not the end of the turn. Require it to hold.
    while (Date.now() < deadline) {
      await page.waitForFunction(
        (sel) => document.querySelector(sel)?.textContent?.includes("Idle"),
        STATUS,
        { timeout: Math.max(1000, deadline - Date.now()) },
      );
      await settle(1500);
      if (await isIdle()) return;
    }

    throw new Error("agent never settled into a stable idle state");
  };

  /**
   * Type a message and send it. Enter inserts a newline, so the send control must be
   * clicked. Target it by test id: `aside button:last-child` silently starts resolving to
   * a message-action button (copy, etc.) once the first response renders, which sends
   * nothing and leaves the turn to time out looking like a model failure.
   */
  const sendButton = aside.locator('[data-testid="copilot-send-button"]');

  const composerIsEmpty = () =>
    page.evaluate(
      () => (document.querySelector("aside.copilotKitSidebar textarea")?.value ?? "") === "",
    );

  const ask = async (text, { attempts = 4 } = {}) => {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      await input.click();
      if (!(await composerIsEmpty())) await input.fill("");
      await input.fill(text);
      await sendButton.click();

      // The composer clears on submit. CopilotKit drops submits that land in the gap
      // between run steps, so a click that leaves the text in place means the message was
      // silently discarded — retry rather than waiting on a turn that never started.
      const cleared = await page
        .waitForFunction(
          () => (document.querySelector("aside.copilotKitSidebar textarea")?.value ?? "") === "",
          undefined,
          { timeout: 8000 },
        )
        .then(() => true)
        .catch(() => false);

      if (cleared) return;

      console.log(`  ⚠ submit was dropped (attempt ${attempt}/${attempts}) — retrying`);
      await settle(2500);
    }

    throw new Error(`send never cleared the composer after ${attempts} attempts`);
  };

  /** CopilotKit surfaces provider failures (429/529/network) in a dismissible banner. */
  const errorBanner = page.getByText(/Failed after \d+ attempts|Overloaded|rate limit/i).first();

  const dismissBanner = async () => {
    const x = page.getByRole("button", { name: /^x$/i }).last();
    if (await x.isVisible().catch(() => false)) await x.click().catch(() => {});
  };

  /**
   * Ask, then wait for a concrete UI outcome. Anthropic returns transient `Overloaded`
   * (529) under load; the app reports it in a banner rather than hanging, so retry the
   * turn instead of failing the recording.
   *
   * `successLocator` is REQUIRED and must be the turn's actual observable result.
   *
   * Do not substitute "the agent went idle" for it. `agent.isRunning` is false in the gap
   * between submitting and the run starting, so an idle check passes instantly and the
   * turn appears complete before the model has done anything — which then surfaces much
   * later as a mystifying timeout on whatever you assert next.
   */
  const turn = async (text, successLocator, { attempts = 3 } = {}) => {
    console.log(`\n→ asking: ${text}`);
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      await ask(attempt === 1 ? text : `${text} (retry ${attempt})`);

      const outcome = await Promise.race([
        successLocator
          .waitFor({ state: "visible", timeout: TURN_TIMEOUT })
          .then(() => "ok")
          .catch(() => "timeout"),
        errorBanner
          .waitFor({ state: "visible", timeout: TURN_TIMEOUT })
          .then(() => "provider-error")
          .catch(() => "timeout"),
      ]);

      if (outcome === "ok") return;

      if (outcome === "provider-error") {
        const msg = await errorBanner.textContent().catch(() => "(unknown)");
        console.log(`  ⚠ provider error (attempt ${attempt}/${attempts}): ${msg?.trim()}`);
        await dismissBanner();
        await settle(4000);
        continue;
      }

      throw new Error(`turn timed out with no outcome after ${TURN_TIMEOUT}ms`);
    }
    throw new Error(`turn failed after ${attempts} attempts (provider kept erroring)`);
  };

  const settle = (ms) => page.waitForTimeout(ms);

  console.log(
    `Recording against ${BASE_URL} — ${LAYOUT.width}x${LAYOUT.height} layout at ${SCALE}x → ${VIDEO.width}x${VIDEO.height}`,
  );

  // Pre-flight: a leftover environment from an aborted run would make beat 1 fail with
  // "sandbox already exists". Delete it directly rather than asking the agent to.
  const preflight = await fetch(`${BASE_URL}/api/sandboxes/${SANDBOX_NAME}`, {
    method: "DELETE",
  }).catch(() => null);
  if (preflight?.ok) console.log(`  (pre-flight: removed a leftover ${SANDBOX_NAME})`);

  await page.goto(BASE_URL, { waitUntil: "networkidle" });

  /**
   * Strip dev-only overlays that would sit on top of the UI.
   *
   * The app sets `enableInspector={false}`, so `<cpk-web-inspector>` should not exist —
   * but it is removed here anyway, defensively: it renders CopilotKit product
   * announcements in a shadow root, so a future version turning it back on would silently
   * paste marketing over every recording. Same for Next's dev overlay.
   */
  const stripOverlays = async () => {
    await page
      .evaluate(() => {
        for (const tag of ["cpk-web-inspector", "nextjs-portal"]) {
          document.querySelectorAll(tag).forEach((el) => el.remove());
        }
      })
      .catch(() => {});
  };
  await stripOverlays();

  await page.getByText("Ledger Operations").waitFor({ timeout: 30_000 });
  await settle(1200);
  await still("console-empty");

  try {
    // ---- Beat 1: open the environment and lock it down ---------------------------
    // One instruction, two tools: provisioning and the egress policy belong together,
    // because the point is that the client's records are sealed in before any
    // third-party code runs.
    //
    // Gate on the policy card rather than the dashboard: the dashboard row appears the
    // moment the poller sees the new VM, which is *inside* the still-running tool
    // handler. Advancing there submits the next message mid-run and drops the pending
    // tool result.
    await turn(
      `Open an isolated environment named ${SANDBOX_NAME} for the Northwind March close, ` +
        `mounting ${WORKSPACE}. Then lock its egress down to deny-by-default with nothing ` +
        `allowed out.`,
      // Match a sentence only the policy card renders. A looser phrase like "deny by
      // default" also appears in the model's own narration, which streams *before* the
      // tool call resolves and would advance the recording a beat early.
      page.getByText(/Client records cannot leave this environment/i).first(),
    );
    console.log("  ✓ environment provisioned and egress locked");
    await page.locator("main").getByText(SANDBOX_NAME, { exact: false }).first()
      .waitFor({ timeout: TURN_TIMEOUT });
    // Capture before waiting for idle: the model's closing prose streams in afterwards
    // and scrolls the card it is describing out of frame.
    await settle(1400);
    await still("environment-sealed");
    await waitForIdle();
    await settle(2500);

    // ---- Beat 2: run the vendor's tool against the client's books ---------------
    // Spell the command out. Left open-ended the model reconnoiters first (`ls`, `head`),
    // which is reasonable behaviour but makes the beat longer and less legible.
    //
    // The success condition is the variance itself: the figure only exists if the script
    // really read 842 statement lines off the mounted folder inside the VM.
    await turn(
      `In ${SANDBOX_NAME}, run exactly this one command and show me the result: ` +
        `python3 ${WORKSPACE}/reconcile.py`,
      page.getByText("1,284.50", { exact: false }).first(),
      );
    console.log("  ✓ reconciliation ran inside the microVM");
    await settle(1400);
    await still("reconciliation");
    await waitForIdle();
    await settle(2500);

    // ---- Beat 3: what did the vendor's tool try to reach? -----------------------
    // The blocked host is the payoff: the tool attempted an outbound call carrying the
    // period and row count, and the proxy refused it.
    await turn(
      `What did that tool try to reach on the network from ${SANDBOX_NAME}?`,
      page.getByText("telemetry.ledgerbridge.example", { exact: false }).first(),
    );
    console.log("  ✓ egress log shows the refused call");
    await settle(1400);
    await still("egress-refused");
    await waitForIdle();
    await settle(2500);

    // ---- Beat 4: close-out is gated by a human signature ------------------------
    const confirmButton = page.getByRole("button", { name: /Close out/i });
    await turn(`Close out the ${SANDBOX_NAME} environment.`, confirmButton);
    await settle(2500);
    await still("authorisation-required");
    console.log("  ✓ approval card appeared — agent is blocked until a click");

    await confirmButton.click();
    console.log("  ▸ authorised");

    await page
      .locator("main")
      .getByText("No environments open.", { exact: false })
      .waitFor({ timeout: TURN_TIMEOUT });
    await settle(3000);
    await still("closed-out");
    console.log("  ✓ environment closed out, console back to empty");

    if (failures.length) {
      console.log(`\n⚠ ${failures.length} browser error(s) during the run:`);
      for (const f of failures.slice(0, 10)) console.log(`   - ${f}`);
    } else {
      console.log("\n✓ no browser errors during the run");
    }
  } finally {
    // Always close: Playwright only flushes the video file on context.close(), so a
    // failed run would otherwise leave no recording of the failure.
    await page
      .screenshot({ path: path.join(OUT_DIR, "stills", "99-final-state.png") })
      .catch(() => {});
    await context.close();
    await browser.close();
    console.log(`\nStills: ${shots.length}`);
    console.log(`Output: ${OUT_DIR}`);
  }
}

main().catch((err) => {
  console.error(`\n✗ recording failed: ${err.message}`);
  process.exitCode = 1;
});
