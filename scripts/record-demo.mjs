/**
 * Records a demo of the Docker Sandboxes Controller driving a real microVM.
 *
 * Runs the app end-to-end through the chat UI: create a sandbox, exec inside it, then
 * remove it through the human-in-the-loop approval card. Captures video plus a still at
 * each beat.
 *
 * Usage: node scripts/record-demo.mjs <baseUrl> [outDir]
 */

import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const BASE_URL = process.argv[2];
const OUT_DIR = process.argv[3] ?? "demo-output";

if (!BASE_URL) {
  console.error("usage: node scripts/record-demo.mjs <baseUrl> [outDir]");
  process.exit(1);
}

const VIEWPORT = { width: 1440, height: 900 };
const SANDBOX_NAME = "demo-box";
/** Must sit under SANDBOX_WORKSPACE_ROOT (default ~/Projects) or the mount is refused. */
const WORKSPACE = process.env.DEMO_WORKSPACE ?? path.join(os.homedir(), "Projects", "sbx-demo");

/** Agent turns involve real LLM latency, image pulls, and VM boots. */
const TURN_TIMEOUT = 240_000;

const shots = [];

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(path.join(OUT_DIR, "video"), { recursive: true });
  await mkdir(path.join(OUT_DIR, "stills"), { recursive: true });

  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: VIEWPORT,
    recordVideo: { dir: path.join(OUT_DIR, "video"), size: VIEWPORT },
    deviceScaleFactor: 1,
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
   * side now, but the demo should not provoke it: a dropped result means a forgotten
   * action.
   *
   * Dashboard state is NOT a completion signal — `refresh()` runs inside the tool
   * handler, well before the turn finishes. The header's Working/Idle text mirrors
   * `agent.isRunning`, which is the real one.
   */
  const isIdle = () =>
    page.evaluate(() =>
      /Idle/.test(document.querySelector("main header p")?.textContent ?? ""),
    );

  const waitForIdle = async (timeout = TURN_TIMEOUT) => {
    const deadline = Date.now() + timeout;

    // Let the run start so we don't observe the pre-submit idle state.
    await page
      .waitForFunction(
        () => document.querySelector("main header p")?.textContent?.includes("Working"),
        undefined,
        { timeout: 30_000 },
      )
      .catch(() => console.log("  (note: never observed 'Working' — turn may have been fast)"));

    // `isRunning` flickers false in the gap between a tool result and the follow-up step,
    // so a single idle reading is not the end of the turn. Require it to hold.
    while (Date.now() < deadline) {
      await page.waitForFunction(
        () => document.querySelector("main header p")?.textContent?.includes("Idle"),
        undefined,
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

  const ask = async (text, { attempts = 3 } = {}) => {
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
   */
  /**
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

  console.log(`Recording against ${BASE_URL}`);

  // Pre-flight: a leftover sandbox from an aborted run would make beat 1 fail with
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

  await page.getByText("Docker Sandboxes Controller").waitFor({ timeout: 30_000 });
  await settle(1200);
  await still("dashboard-empty");

  try {
    // ---- Beat 1: create a sandbox -----------------------------------------------
    // Gate on the tool card printing the CLI's own "Created sandbox" output, which only
    // renders at status === "complete".
    //
    // Do NOT gate on the dashboard card here: it appears the moment the poller sees the
    // new VM, which is *inside* the still-running tool handler. Advancing there submits
    // the next message mid-run, drops the pending tool result, and makes the model
    // re-issue createSandbox — which then fails with "sandbox already exists".
    await turn(
      `Create a shell sandbox named ${SANDBOX_NAME} mounting ${WORKSPACE}. ` +
        `Tell me when it is running.`,
      page.getByText(/Created sandbox/i).first(),
    );
    console.log("  ✓ createSandbox completed");
    await page
      .locator("main")
      .getByText(SANDBOX_NAME, { exact: false })
      .first()
      .waitFor({ timeout: TURN_TIMEOUT });
    await page.locator("main").getByText("running").first().waitFor({ timeout: TURN_TIMEOUT });
    console.log("  ✓ sandbox visible on dashboard");
    await waitForIdle();
    console.log("  ✓ turn complete (agent idle)");
    await settle(2500);
    await still("sandbox-running");

    // ---- Beat 2: exec inside the microVM ----------------------------------------
    // Spell the command out. Left open-ended, the model reconnoiters first (`pwd && ls`),
    // which is reasonable behaviour but makes the beat longer and less legible.
    //
    // The success condition is the kernel string itself: `linuxkit` can only appear if the
    // command really ran inside the VM rather than on the host.
    await turn(
      `In ${SANDBOX_NAME}, run exactly this one command and show me the output: ` +
        `uname -sr && whoami && cat ${WORKSPACE}/data.txt`,
      page.getByText("linuxkit", { exact: false }).first(),
    );
    console.log("  ✓ exec output present (kernel string proves microVM)");
    await waitForIdle();
    console.log("  ✓ turn complete (agent idle)");
    await settle(2500);
    await still("exec-output");

    // ---- Beat 3: destructive op gated by human approval ------------------------
    const confirmButton = page.getByRole("button", { name: /Remove permanently/i });
    await turn(`Remove the ${SANDBOX_NAME} sandbox.`, confirmButton);
    await settle(2500);
    await still("approval-card");
    console.log("  ✓ approval card appeared — agent is blocked until a click");

    await confirmButton.click();
    console.log("  ▸ approved");

    await page
      .locator("main")
      .getByText("No sandboxes yet", { exact: false })
      .waitFor({ timeout: TURN_TIMEOUT });
    await settle(3000);
    await still("removed");
    console.log("  ✓ sandbox removed, dashboard back to empty");

    if (failures.length) {
      console.log(`\n⚠ ${failures.length} browser error(s) during the run:`);
      for (const f of failures.slice(0, 10)) console.log(`   - ${f}`);
    } else {
      console.log("\n✓ no browser errors during the run");
    }
  } finally {
    // Always close: Playwright only flushes the video file on context.close(), so a
    // failed run would otherwise leave no recording of the failure.
    await page.screenshot({ path: path.join(OUT_DIR, "stills", "99-final-state.png") }).catch(() => {});
    await context.close();
    await browser.close();
    console.log(`\nStills: ${shots.length}`);
    console.log(`Output: ${OUT_DIR}`);
  }
}

main().catch((err) => {
  console.error(`\n✗ demo failed: ${err.message}`);
  process.exitCode = 1;
});
