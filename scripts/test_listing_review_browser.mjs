/** Browser acceptance test using the loopback synthetic preview only. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { SAMPLE_REVIEW_FILENAME, sampleListingReviewEvidence } from "../tools/design-preview/listing-review-fixture.mjs";

const origin = process.argv[2] ?? "http://127.0.0.1:4173";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error("Use the local synthetic preview");
const output = resolve(process.argv[3] ?? "../outputs/listing-review-browser");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.FORTMARK_TEST_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
const checks = [], errors = [];
function check(name, result) {
  assert(result, name);
  checks.push(name);
  console.log(`PASS ${name}`);
}

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(12000);
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());

  const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const dialog = () => page.getByRole("dialog");
  const review = page.locator("#closing-review");
  const fileName = "Sample Seabreeze Listing";
  const finalItem = "Confirm closing and handoff arrangements";
  const evidenceItem = "Review the closing file and supporting documents";
  const reason = "Please attach the sample settlement document and correct the actual closing date.";
  const status = name => review.getByText(name, { exact: true }).waitFor();
  const role = value => page.getByLabel("Preview role", { exact: true }).selectOption(value);
  const home = () => page.getByRole("link", { name: "FortMark home", exact: true }).click();
  const agentLink = () => page.getByRole("link", { name: "Pilot transaction", exact: true }).click();
  const closingDateField = () => dialog().getByLabel("Actual closing date", { exact: true });
  const pendingLink = () => page.getByRole("link", { name: /Pending broker review.*Sample Seabreeze Listing/ });
  async function acknowledge() {
    const agreement = dialog().getByRole("region", { name: "Mock closing acknowledgement", exact: true });
    const checkbox = dialog().getByRole("checkbox", { name: /I reviewed this mock acknowledgement/ });
    await agreement.focus();
    await agreement.press("End");
    await checkbox.click();
  }

  await page.goto(`${origin}/preview?view=%2Ftransactions%2Fsample-listing-review&scenario=interactive&pilot=listing-review`);
  await status("File in progress");
  check("the agent starts with one checklist item left and no submit or close action",
    await page.getByText("11 of 12 required complete", { exact: true }).isVisible()
    && !await button("Submit closing packet", review).count()
    && !await button("Close transaction", review).count());

  await home();
  async function closedCount() {
    const count = page.getByText(/^(?:\d+ deals? closed in |Nothing closed this month)/);
    await count.waitFor();
    return Number((await count.innerText()).match(/^\d+/)?.[0] ?? 0);
  }
  const beforeCloseCount = await closedCount();
  await button("Open broker view").click();
  await page.getByRole("heading", { name: "Broker review queue", exact: true }).waitFor();
  await page.getByText("No pending reviews", { exact: true }).waitFor();
  await home();
  const emptyQueueLink = page.getByRole("link", { name: /Broker review.*No pending reviews/ });
  await emptyQueueLink.waitFor();
  check("Broker Home links to the queue before any file is submitted", await emptyQueueLink.isVisible());
  await emptyQueueLink.click();
  await role("agent");
  await agentLink();
  await button(`Complete: ${finalItem}`).click();
  await button("Confirm complete", dialog()).click();
  await status("Ready to submit");
  await button("Submit closing packet", review).click();
  check("the agent acknowledges the file before submitting", !await button("Send to broker", dialog()).isEnabled());
  await acknowledge();
  const reviewDay = await closingDateField().getAttribute("max");
  const offsetClosingDay = days => new Date(Date.parse(`${reviewDay}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  const firstClosingDate = offsetClosingDay(-2);
  const correctedClosingDate = offsetClosingDay(-1);
  check("acknowledging the file still requires an actual closing date",
    !await button("Send to broker", dialog()).isEnabled() && await closingDateField().inputValue() === "");
  await closingDateField().fill(offsetClosingDay(1));
  check("the agent cannot submit a future date as an actual closing date", !await button("Send to broker", dialog()).isEnabled());
  await closingDateField().fill(firstClosingDate);
  await dialog().getByLabel("Note (optional)", { exact: true }).fill("Listing file ready for the first review.");
  await button("Send to broker", dialog()).click();
  await status("Pending broker review");
  check("agent submission is pending and cannot be self-reviewed as Agent",
    !await button("Send back", review).count() && !await button("Accept and close", review).count()
    && !await button("Close transaction", review).count());

  await home();
  await pendingLink().waitFor();
  check("Agent Home shows a pending broker review link", await pendingLink().isVisible());
  await role("broker");
  await home();
  await page.getByRole("link", { name: /file needs broker review/ }).click();
  await page.getByRole("heading", { name: "Broker review queue", exact: true }).waitFor();
  const queueEntry = page.getByRole("link", { name: /Sample Seabreeze Listing.*Closing review/ });
  await queueEntry.click();
  await button("Send back", review).click();
  check("the broker must enter a correction reason", !await button("Send back", dialog()).isEnabled());
  await dialog().getByLabel("Reason for sending back").fill(reason);
  await button("Send back", dialog()).click();
  await status("Changes requested");
  check("the broker can return the file from the queue", await review.getByRole("region", { name: "Broker feedback", exact: true }).getByText(reason, { exact: true }).isVisible());

  await role("agent");
  await home();
  await page.getByRole("link", { name: /Broker requested changes.*Sample Seabreeze Listing/ }).click();
  await status("Changes requested");
  await page.screenshot({ path: resolve(output, "listing-broker-feedback.png") });
  await button(`Files for ${evidenceItem}`).click();
  await dialog().locator('input[type="file"]').setInputFiles({
    name: SAMPLE_REVIEW_FILENAME,
    mimeType: "application/pdf",
    buffer: Buffer.from(sampleListingReviewEvidence()),
  });
  await button("Confirm upload", dialog()).click();
  await dialog().getByText(SAMPLE_REVIEW_FILENAME, { exact: true }).waitFor();
  await button("Close", dialog()).last().click();
  await button("Resubmit closing packet", review).click();
  check("resubmission lets the agent correct their previously entered closing date", await closingDateField().inputValue() === firstClosingDate);
  await closingDateField().fill(correctedClosingDate);
  await acknowledge();
  await dialog().getByLabel("Note (optional)", { exact: true }).fill("Sample settlement document added to the closing checklist.");
  await button("Resubmit to broker", dialog()).click();
  await status("Pending broker review");
  check("agent attaches correction evidence and resubmits", await review.getByRole("region", { name: "Agent submission note", exact: true }).getByText("Sample settlement document added to the closing checklist.", { exact: true }).isVisible());

  await role("broker");
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Accept and close", review).click();
  check("broker acceptance dialog fits a phone viewport", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  check("the broker must confirm the corrected agent date before accepting",
    await dialog().locator(`time[datetime="${correctedClosingDate}"]`).isVisible() && !await button("Accept and close", dialog()).isEnabled());
  await dialog().getByRole("checkbox", { name: "I confirm this is the actual closing date." }).click();
  await button("Accept and close", dialog()).click();
  await status("Closed");
  check("the broker's acceptance closes the file immediately", await review.getByText(/Accepted and closed by Sample Broker/).isVisible());
  await role("agent");
  await status("Closed");
  check("the agent sees Closed without another action", !await button("Close transaction", review).count());
  const formattedClosingDate = new Date(`${correctedClosingDate}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  check("the closed property shows the confirmed date instead of the review day",
    await page.locator('[data-transaction-section="property-contract"]').getByText(formattedClosingDate, { exact: true }).isVisible());
  await review.getByText("Broker review history (2)", { exact: true }).click();
  check("closed file retains both rounds with distinct agent and broker actors",
    await review.getByText("Sent back by Sample Broker", { exact: true }).isVisible()
    && await review.getByText("Accepted by Sample Broker", { exact: true }).isVisible()
    && await review.getByText("Submitted by Sample Agent", { exact: true }).count() === 2);

  await page.setViewportSize({ width: 1440, height: 1000 });
  await home();
  const countThisMonth = correctedClosingDate.slice(0, 7) === reviewDay.slice(0, 7) ? 1 : 0;
  check("Home reports the closing in the month of the confirmed date and clears the review task",
    await closedCount() === beforeCloseCount + countThisMonth && !await pendingLink().count());
  await page.getByRole("link", { name: "Transactions", exact: true }).click();
  await button("Closed & exited").click();
  await button(fileName).waitFor();
  check("closed worklist contains the completed Listing", await button(fileName).isVisible());
  await page.goto(`${origin}/preview?view=%2Ftransactions%3Fworklist%3Dbroker-review&scenario=interactive&pilot=listing-review&start=broker`);
  await queueEntry.waitFor();
  assert.equal(await page.getByLabel("Preview role", { exact: true }).inputValue(), "broker");
  await queueEntry.click();
  await status("Pending broker review");
  check("the direct broker link starts in the Broker role with a submitted sample and decision controls",
    await button("Send back", review).isVisible() && await button("Accept and close", review).isVisible());
  check("there were no uncaught browser errors", errors.length === 0);
  await writeFile(resolve(output, "results.json"), JSON.stringify({ checks, errors, origin }, null, 2));
} catch (error) {
  await writeFile(resolve(output, "failure.json"), JSON.stringify({ checks, errors, error: String(error) }, null, 2));
  throw error;
} finally {
  await browser.close();
}
