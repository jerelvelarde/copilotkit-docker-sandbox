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
import path from "node:path";

const BASE_URL = process.argv[2];
const OUT_DIR = process.argv[3] ?? "demo-output";

if (!BASE_URL) {
  console.error("usage: node scripts/record-demo.mjs <baseUrl> [outDir]");
  process.exit(1);
}

const VIEWPORT = { width: 1440, height: 900 };
const SANDBOX_NAME = "demo-box";
const WORKSPACE = "/Users/jerel-cpk/Projects/sbx-demo";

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
    step += 1;
    const file = path.join(OUT_DIR, "stills", `${String(step).padStart(2, "0")}-${label}.png`);
    await page.screenshot({ path: file });
    shots.push(file);
    console.log(`  ▸ still: ${label}`);
  };

  const header = page.locator("main header p");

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
  const waitForIdle = async (timeout = TURN_TIMEOUT) => {
    // Let the run start so we don't observe the pre-submit idle state.
    await page.waitForFunction(
      () => document.querySelector("main header p")?.textContent?.includes("Working"),
      undefined,
      { timeout: 30_000 },
    ).catch(() => console.log("  (note: never observed 'Working' — turn may have been fast)"));

    await page.waitForFunction(
      () => document.querySelector("main header p")?.textContent?.includes("Idle"),
      undefined,
      { timeout },
    );
    await expect_(header, "Idle");
  };

  const expect_ = async (locator, needle) => {
    const text = await locator.textContent();
    if (!text?.includes(needle)) throw new Error(`expected "${needle}" in "${text}"`);
  };

  /**
   * Type a message and send it. Enter inserts a newline, so the send control must be
   * clicked. Target it by test id: `aside button:last-child` silently starts resolving to
   * a message-action button (copy, etc.) once the first response renders, which sends
   * nothing and leaves the turn to time out looking like a model failure.
   */
  const sendButton = aside.locator('[data-testid="copilot-send-button"]');

  const ask = async (text) => {
    await input.click();
    await input.fill(text);
    await sendButton.click();

    // The composer clears on submit. If it did not, the click did not send — fail here
    // rather than blaming the model for a turn that never started.
    await page
      .waitForFunction(
        () => (document.querySelector("aside.copilotKitSidebar textarea")?.value ?? "") === "",
        undefined,
        { timeout: 10_000 },
      )
      .catch(() => {
        throw new Error("send did not clear the composer — the message was never submitted");
      });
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
  const turn = async (text, successLocator, { attempts = 3 } = {}) => {
    console.log(`\n→ asking: ${text}`);
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      await ask(attempt === 1 ? text : `${text} (retry ${attempt})`);

      // With no locator, "the agent went idle" is the outcome. A turn may contain several
      // tool calls — the model often explores before doing the asked-for thing — so any
      // single intermediate artifact is the wrong thing to wait on.
      const success = successLocator
        ? successLocator.waitFor({ state: "visible", timeout: TURN_TIMEOUT })
        : waitForIdle(TURN_TIMEOUT);

      const outcome = await Promise.race([
        success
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
  await page.goto(BASE_URL, { waitUntil: "networkidle" });

  // Dismiss the Next.js dev overlay / toasts if present so they don't cover the UI.
  await page
    .locator("nextjs-portal")
    .evaluateAll((els) => els.forEach((el) => el.remove()))
    .catch(() => {});

  await page.getByText("Docker Sandboxes Controller").waitFor({ timeout: 30_000 });
  await settle(1200);
  await still("dashboard-empty");

  try {
    // ---- Beat 1: create a sandbox -----------------------------------------------
    // The dashboard card is the proof, not the chat text.
    await turn(
      `Create a shell sandbox named ${SANDBOX_NAME} mounting ${WORKSPACE}. ` +
        `Tell me when it is running.`,
      page.locator("main").getByText(SANDBOX_NAME, { exact: false }).first(),
    );
    await page.locator("main").getByText("running").first().waitFor({ timeout: TURN_TIMEOUT });
    console.log("  ✓ sandbox visible on dashboard");
    await waitForIdle();
    console.log("  ✓ turn complete (agent idle)");
    await settle(2500);
    await still("sandbox-running");

    // ---- Beat 2: exec inside the microVM ----------------------------------------
    // Spell the command out. Left open-ended, the model reconnoiters first (`pwd && ls`),
    // which is reasonable behaviour but makes the beat longer and less legible.
    await turn(
      `In ${SANDBOX_NAME}, run exactly this one command and show me the output: ` +
        `uname -sr && whoami && cat ${WORKSPACE}/data.txt`,
    );
    console.log("  ✓ turn complete (agent idle)");

    // linuxkit only appears if we really executed inside the VM.
    await page.getByText("linuxkit", { exact: false }).first().waitFor({ timeout: 30_000 });
    console.log("  ✓ exec output present (kernel string proves microVM)");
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
