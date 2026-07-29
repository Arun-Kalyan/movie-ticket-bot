const { chromium } = require("playwright");
const https = require("https");
const fs = require("fs");

// ─────────────────────────────────────────
//  CONFIG
// ─────────────────────────────────────────
const CONFIG = {
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID:   process.env.TELEGRAM_CHAT_ID || "-1004388873782",

  MOVIE_URL:
    "https://www.district.in/movies/spider-man-brand-new-day-movie-tickets-in-chennai-MV194537?fromdate=2026-08-01",

  // Each entry: [search keyword, display name]
  TARGET_THEATRES: [
    ["Marina Mall",    "INOX The Marina Mall OMR"],
    ["Phoenix Market", "INOX Phoenix Market City"],
    ["Palazzo",        "PVR Palazzo"],
    ["Escape",         "HDFC Millennia PVR Escape"],
    ["VR Mall",        "PVR VR Mall, Anna Nagar"],
  ],

  TARGET_DATE:     "August 1, 2026",
  SCREENSHOT_PATH: "/tmp/district-screenshot.png",

  // TEST MODE — set to true in GitHub Secrets to test screenshot with Jana Nayagan
  // Set back to false once confirmed working
  TEST_MODE: process.env.TEST_MODE === "true",
  TEST_URL:  "https://www.district.in/movies/jana-nayagan-movie-tickets-in-chennai-MV188681",
};
// ─────────────────────────────────────────

// ── Send a text message ──────────────────
function sendTelegram(message) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      chat_id:    CONFIG.TELEGRAM_CHAT_ID,
      text:       message,
      parse_mode: "HTML",
    });
    const options = {
      hostname: "api.telegram.org",
      path:     `/bot${CONFIG.TELEGRAM_BOT_TOKEN}/sendMessage`,
      method:   "POST",
      headers:  {
        "Content-Type":   "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    };
    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.ok) { console.log("✅ Telegram message sent!"); resolve(true); }
          else { console.error("❌ Telegram error:", parsed); reject(parsed); }
        } catch (e) { reject(e); }
      });
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

// ── Send a screenshot photo ──────────────
async function sendTelegramPhoto(imagePath, caption) {
  const { execFileSync } = require("child_process");

  console.log("📤 Sending screenshot...");
  console.log("   file exists :", fs.existsSync(imagePath));
  console.log("   file size   :", fs.existsSync(imagePath) ? fs.statSync(imagePath).size + " bytes" : "N/A");

  const url = "https://api.telegram.org/bot" + CONFIG.TELEGRAM_BOT_TOKEN + "/sendPhoto";

  // Plain ASCII caption — safe for curl args (no emojis or newlines)
  const safeCaption = caption
    .replace(/[^\x20-\x7E]/g, "")  // keep only printable ASCII
    .replace(/\n/g, " ")
    .slice(0, 1024);

  let result = "";
  try {
    result = execFileSync("curl", [
      "-s",
      "--max-time", "30",
      "-X", "POST", url,
      "-F", "chat_id=" + CONFIG.TELEGRAM_CHAT_ID,
      "-F", "parse_mode=HTML",
      "-F", "caption=" + safeCaption,
      "-F", "photo=@" + imagePath,
    ], { encoding: "utf8", timeout: 35000 });
  } catch (e) {
    console.error("❌ curl error:", e.message);
    console.error("   stdout:", e.stdout || "");
    console.error("   stderr:", e.stderr || "");
    throw e;
  }

  console.log("📤 curl response:", result);
  const parsed = JSON.parse(result);
  if (parsed.ok) {
    console.log("📸 Screenshot sent to Telegram!");
    return true;
  } else {
    console.error("❌ Photo send error:", JSON.stringify(parsed));
    throw new Error("Telegram sendPhoto failed: " + JSON.stringify(parsed));
  }
}

// ── Scroll to theatre and take screenshot ─
async function takeTargetedScreenshot(page, theatreName) {
  await page.evaluate((name) => {
    const all = Array.from(document.querySelectorAll("*"));
    for (const el of all) {
      if (
        el.children.length < 5 &&
        el.textContent &&
        el.textContent.toLowerCase().includes(name.toLowerCase())
      ) {
        el.scrollIntoView({ behavior: "instant", block: "center" });
        return;
      }
    }
  }, theatreName);
  await page.waitForTimeout(1000);
  await page.screenshot({ path: CONFIG.SCREENSHOT_PATH });
  console.log("📸 Screenshot saved — " + fs.statSync(CONFIG.SCREENSHOT_PATH).size + " bytes");
}

// ── Main ticket check ────────────────────
async function checkTickets() {
  console.log("🚀 Launching browser...");
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });
  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    viewport:  { width: 390, height: 844 },
  });
  const page = await context.newPage();

  try {
    console.log("📡 Loading District page...");
    await page.goto(CONFIG.MOVIE_URL, { waitUntil: "networkidle", timeout: 45000 });
    await page.waitForTimeout(5000);

    // Scroll to bottom repeatedly to trigger lazy loading of all theatres
    console.log("📜 Scrolling to load all theatres...");
    let lastHeight = 0;
    for (let i = 0; i < 25; i++) {
      await page.evaluate(() => {
        // Try scrolling every possible scrollable container
        window.scrollTo(0, document.body.scrollHeight);
        document.body.scrollTop = document.body.scrollHeight;
        document.documentElement.scrollTop = document.documentElement.scrollHeight;
        // Also scroll any tall inner div (District uses a scrollable container)
        const divs = Array.from(document.querySelectorAll("div"));
        divs.forEach(d => {
          if (d.scrollHeight > d.clientHeight + 100) {
            d.scrollTop = d.scrollHeight;
          }
        });
      });
      await page.waitForTimeout(2000);
      const newHeight = await page.evaluate(() => Math.max(
        document.body.scrollHeight,
        document.documentElement.scrollHeight,
        ...Array.from(document.querySelectorAll("div")).map(d => d.scrollHeight)
      ));
      if (newHeight === lastHeight) {
        console.log(`  → No change at scroll ${i + 1}, done.`);
        break;
      }
      lastHeight = newHeight;
      console.log(`  → Scroll ${i + 1}: max height ${newHeight}px`);
    }
    console.log("✅ Finished scrolling");

    const results = [];

    for (const [keyword, displayName] of CONFIG.TARGET_THEATRES) {
      const result = await page.evaluate((kw) => {
        // Find ALL text nodes containing the keyword
        const walker = document.createTreeWalker(
          document.body,
          NodeFilter.SHOW_TEXT,
          null
        );

        let theatreNode = null;
        let node;
        while ((node = walker.nextNode())) {
          if (node.textContent.toLowerCase().includes(kw.toLowerCase())) {
            theatreNode = node;
            break;
          }
        }
        if (!theatreNode) return { found: false, times: "" };

        // Walk UP from the text node to find the theatre card
        // The card is the ancestor that contains show times but is SMALLER
        // than the full list — we detect this by checking if a parent
        // has significantly more times than its child
        let el = theatreNode.parentElement;
        let cardEl = null;

        for (let i = 0; i < 20; i++) {
          if (!el || !el.parentElement) break;
          const myTimes = (el.textContent || "").match(/\d{1,2}:\d{2}\s*(AM|PM)/gi) || [];
          const parentTimes = (el.parentElement.textContent || "").match(/\d{1,2}:\d{2}\s*(AM|PM)/gi) || [];

          if (myTimes.length > 0) {
            cardEl = el;
            // If parent has significantly more times, we found the card boundary
            if (parentTimes.length > myTimes.length + 5) break;
          }
          el = el.parentElement;
        }

        if (!cardEl) return { found: true, times: "" };

        const times = (cardEl.textContent || "").match(/\d{1,2}:\d{2}\s*(AM|PM)/gi) || [];
        const uniqueTimes = [...new Set(times)];
        const format = /PXL/i.test(cardEl.textContent) ? " [PXL]" : /IMAX/i.test(cardEl.textContent) ? " [IMAX]" : "";
        return { found: true, times: uniqueTimes.slice(0, 8).join(", ") + format };
      }, keyword);

      if (!result.found) {
        console.log(`ℹ️  "${displayName}" — not listed yet`);
      } else if (!result.times) {
        console.log(`ℹ️  "${displayName}" — listed but no bookable shows yet`);
      } else {
        console.log(`🎟️  "${displayName}" — Shows: ${result.times}`);
        results.push({ theatre: displayName, times: result.times });
      }
    }

    await browser.close();
    return results;

  } catch (err) {
    console.error("⚠️  Error:", err.message);
    await browser.close();
    return [];
  }
}

// ── Disable workflow via GitHub API ─────────────────────────────────────────
async function disableWorkflow() {
  const token    = process.env.GITHUB_TOKEN;
  const repo     = process.env.GITHUB_REPOSITORY;       // e.g. "Arun-Kalyan/district-ticket-alert"
  const workflow = process.env.GITHUB_WORKFLOW_REF;     // e.g. ".github/workflows/check-tickets.yml"

  if (!token || !repo) {
    console.log("⚠️  GITHUB_TOKEN or GITHUB_REPOSITORY not set — can't auto-disable workflow.");
    console.log("   Manually disable it in GitHub Actions to stop further runs.");
    return;
  }

  // Extract just the workflow filename from the full ref
  const workflowFile = "check-tickets.yml";
  const url = `/repos/${repo}/actions/workflows/${workflowFile}/disable`;

  console.log("🔒 Disabling workflow via GitHub API...");

  return new Promise((resolve) => {
    const options = {
      hostname: "api.github.com",
      path:     url,
      method:   "PUT",
      headers:  {
        "Authorization": "Bearer " + token,
        "Accept":        "application/vnd.github+json",
        "User-Agent":    "district-ticket-alert-bot",
        "Content-Length": 0,
      },
    };

    const req = https.request(options, (res) => {
      console.log("🔒 Disable workflow response status:", res.statusCode);
      if (res.statusCode === 204) {
        console.log("✅ Workflow disabled! No more runs until you re-enable it.");
      } else {
        console.log("⚠️  Unexpected status — check GitHub Actions manually.");
      }
      resolve();
    });
    req.on("error", (e) => {
      console.error("❌ Failed to disable workflow:", e.message);
      resolve(); // don't crash — alert was already sent
    });
    req.end();
  });
}

// ── Test mode ────────────────────────────
async function runTestMode() {
  console.log("\n🧪 TEST MODE — Checking Jana Nayagan for target theatres...");
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });
  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    viewport:  { width: 390, height: 844 },
  });
  const page = await context.newPage();

  try {
    await page.goto(CONFIG.TEST_URL, { waitUntil: "networkidle", timeout: 45000 });
    await page.waitForTimeout(5000);

    const pageText = await page.innerText("body");
    console.log("  → Checking target theatres...");

    let matchedTheatre = null;
    for (const [keyword, displayName] of CONFIG.TARGET_THEATRES) {
      if (pageText.toLowerCase().includes(keyword.toLowerCase())) {
        console.log("  ✅ Found: " + displayName);
        matchedTheatre = { keyword, displayName };
        break;
      } else {
        console.log("  ℹ️  Not found: " + displayName);
      }
    }

    if (matchedTheatre) {
      await takeTargetedScreenshot(page, matchedTheatre.keyword);
    } else {
      console.log("  ⚠️  None of your theatres are showing Jana Nayagan — taking full page screenshot");
      await page.screenshot({ path: CONFIG.SCREENSHOT_PATH, fullPage: true });
    }

    await browser.close();

    const caption = matchedTheatre
      ? "TEST MODE: " + matchedTheatre.displayName + " is showing Jana Nayagan. Screenshot working!"
      : "TEST MODE: None of your target theatres showing Jana Nayagan today. Screenshot feature still working.";

    await sendTelegramPhoto(CONFIG.SCREENSHOT_PATH, caption);
    console.log("🎉 Test complete! Check your Telegram group.");
    process.exit(0);

  } catch (err) {
    console.error("⚠️  Test error:", err.message);
    try { await browser.close(); } catch (e) {}
    process.exit(1);
  }
}

// ── Entry point ──────────────────────────
async function main() {
  if (!CONFIG.TELEGRAM_BOT_TOKEN) {
    console.error("❌ TELEGRAM_BOT_TOKEN env variable is missing!");
    process.exit(1);
  }

  if (CONFIG.TEST_MODE) {
    await runTestMode();
    return;
  }

  const now = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
  console.log(`\n🎬 Ticket check running at ${now} IST`);
  console.log(`🎯 Watching ${CONFIG.TARGET_THEATRES.length} theatres`);
  console.log(`📅 Date: ${CONFIG.TARGET_DATE}\n`);

  const openTheatres = await checkTickets();

  if (openTheatres.length > 0) {
    // Build clean theatre lines — only theatres that have bookable shows
    const theatreLines = openTheatres
      .map((t) => {
        // Show only first 4 show times to keep message short
        const topTimes = t.times.split(", ").slice(0, 4).join(", ");
        const extra = t.times.split(", ").length > 4 ? " & more" : "";
        return `🎭 <b>${t.theatre}</b>\n🕐 ${topTimes}${extra}`;
      })
      .join("\n\n");

    const alertText =
      `🚨 <b>TICKETS NOW OPEN!</b>\n` +
      `🎬 Spider-Man: Brand New Day\n` +
      `📅 August 1, 2026\n\n` +
      `${theatreLines}\n\n` +
      `👉 Book: https://www.district.in/movies/spider-man-brand-new-day-movie-tickets-in-chennai-MV194537?fromdate=2026-08-01`;

    await sendTelegram(alertText);

    // Disable this workflow so it stops running after first alert
    await disableWorkflow();

    console.log("🎉 Alert sent! Bot disabled. Exiting.");
    process.exit(0);

  } else {
    console.log("😴 No tickets yet. Will check again in 5 minutes.");
    process.exit(0);
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
