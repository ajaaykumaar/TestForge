/**
 * Export scaffolds: each target tool gets a runnable Cucumber project implementing the SAME step
 * vocabulary as the TestForge shared library (bdd/steps), so exported .feature files run unchanged.
 * Project-specific Playwright step files are included under /reference for porting.
 */
export type ExportTarget = 'playwright' | 'selenium-java' | 'selenium-ts' | 'cypress' | 'webdriverio' | 'appium-ts' | 'appium-java';
export const EXPORT_TARGETS: Record<ExportTarget, { label: string; mobile: boolean }> = {
  'playwright': { label: 'Playwright + playwright-bdd (TypeScript)', mobile: false },
  'selenium-java': { label: 'Selenium 4 + Cucumber-JVM + TestNG (Java, Maven)', mobile: false },
  'selenium-ts': { label: 'Selenium WebDriver + Cucumber.js (TypeScript)', mobile: false },
  'cypress': { label: 'Cypress + cypress-cucumber-preprocessor (TypeScript)', mobile: false },
  'webdriverio': { label: 'WebdriverIO + Cucumber (TypeScript)', mobile: false },
  'appium-ts': { label: 'Appium 2 + WebdriverIO + Cucumber (TypeScript)', mobile: true },
  'appium-java': { label: 'Appium java-client + Cucumber-JVM + TestNG (Java, Maven)', mobile: true },
};

export interface ExportContext { name: string; slug: string; baseUrl: string; androidPackage?: string; androidActivity?: string; iosBundleId?: string }

const readme = (c: ExportContext, title: string, run: string) => `# ${c.name} — ${title}

Exported from TestForge. Feature files are generated from the TestForge test repository; edit test cases
there and re-export, or treat this folder as the starting point of your own suite.

## Run
\`\`\`
${run}
\`\`\`

## Configuration
- \`BASE_URL\` (web) — default ${c.baseUrl || 'http://localhost:3000'}
- Credentials referenced as \`\${NAME}\` in features are read from environment variables of the same name.

## Step vocabulary
All steps used by the features are implemented in the common steps file. Project-specific steps written
for Playwright in TestForge are in \`reference/\` for porting.
`;

// ── Selenium Java ───────────────────────────────────────────────────
const pomJava = (c: ExportContext, extra = '') => `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.testforge.export</groupId>
  <artifactId>${c.slug}-tests</artifactId>
  <version>1.0.0</version>
  <properties>
    <maven.compiler.release>17</maven.compiler.release>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    <cucumber.version>7.20.1</cucumber.version>
  </properties>
  <dependencies>
    <dependency><groupId>org.seleniumhq.selenium</groupId><artifactId>selenium-java</artifactId><version>4.27.0</version></dependency>${extra}
    <dependency><groupId>io.cucumber</groupId><artifactId>cucumber-java</artifactId><version>\${cucumber.version}</version><scope>test</scope></dependency>
    <dependency><groupId>io.cucumber</groupId><artifactId>cucumber-testng</artifactId><version>\${cucumber.version}</version><scope>test</scope></dependency>
    <dependency><groupId>org.testng</groupId><artifactId>testng</artifactId><version>7.10.2</version><scope>test</scope></dependency>
    <dependency><groupId>io.rest-assured</groupId><artifactId>rest-assured</artifactId><version>5.5.0</version><scope>test</scope></dependency>
  </dependencies>
  <build><plugins><plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-surefire-plugin</artifactId><version>3.5.2</version>
    <configuration><suiteXmlFiles><suiteXmlFile>testng.xml</suiteXmlFile></suiteXmlFiles></configuration></plugin></plugins></build>
</project>
`;
const testngXml = `<!DOCTYPE suite SYSTEM "https://testng.org/testng-1.0.dtd">
<suite name="Cucumber" parallel="methods" thread-count="4" data-provider-thread-count="4">
  <test name="features"><classes><class name="runner.RunCucumberTest"/></classes></test>
</suite>
`;
const javaRunner = `package runner;

import io.cucumber.testng.AbstractTestNGCucumberTests;
import io.cucumber.testng.CucumberOptions;
import org.testng.annotations.DataProvider;

@CucumberOptions(features = "src/test/resources/features", glue = {"steps"},
    plugin = {"pretty", "html:target/cucumber.html", "json:target/cucumber.json"},
    tags = "not @draft")
public class RunCucumberTest extends AbstractTestNGCucumberTests {
  @Override
  @DataProvider(parallel = true)
  public Object[][] scenarios() { return super.scenarios(); }
}
`;
const javaHelpers = `package steps;

import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Resolves \${ENV} references and remembered <values> like the TestForge step library. */
public final class Vars {
  private static final ThreadLocal<Map<String, String>> VARS = ThreadLocal.withInitial(java.util.HashMap::new);
  private Vars() {}
  public static void put(String k, String v) { VARS.get().put(k, v); }
  public static void clear() { VARS.get().clear(); }
  public static String resolve(String text) {
    Matcher m = Pattern.compile("<([\\\\w-]+)>").matcher(text);
    StringBuilder sb = new StringBuilder();
    while (m.find()) m.appendReplacement(sb, Matcher.quoteReplacement(VARS.get().getOrDefault(m.group(1), m.group(0))));
    m.appendTail(sb);
    Matcher e = Pattern.compile("\\\\$\\\\{([A-Z0-9_]+)}").matcher(sb.toString());
    StringBuilder out = new StringBuilder();
    while (e.find()) { String v = System.getenv(e.group(1)); e.appendReplacement(out, Matcher.quoteReplacement(v != null ? v : e.group(0))); }
    e.appendTail(out);
    return out.toString();
  }
}
`;
const seleniumJavaSteps = (c: ExportContext) => `package steps;

import io.cucumber.java.After;
import io.cucumber.java.Before;
import io.cucumber.java.Scenario;
import io.cucumber.java.en.*;
import io.restassured.RestAssured;
import io.restassured.response.Response;
import org.openqa.selenium.*;
import org.openqa.selenium.chrome.ChromeDriver;
import org.openqa.selenium.chrome.ChromeOptions;
import org.openqa.selenium.support.ui.*;
import java.time.Duration;
import java.util.List;
import static org.testng.Assert.*;

/** Selenium implementation of the TestForge shared web + API step vocabulary. */
public class CommonSteps {
  private static final String BASE_URL = System.getenv().getOrDefault("BASE_URL", "${c.baseUrl || 'http://localhost:3000'}");
  private WebDriver driver;
  private WebDriverWait wait;
  private Response response;
  private final java.util.Map<String, String> headers = new java.util.HashMap<>();

  @Before public void start() {
    ChromeOptions o = new ChromeOptions();
    if (!"false".equals(System.getenv("HEADLESS"))) o.addArguments("--headless=new");
    driver = new ChromeDriver(o); // Selenium Manager downloads the matching driver
    wait = new WebDriverWait(driver, Duration.ofSeconds(10));
    Vars.clear();
  }
  @After public void stop(Scenario s) {
    if (s.isFailed() && driver != null) s.attach(((TakesScreenshot) driver).getScreenshotAs(OutputType.BYTES), "image/png", "failure");
    if (driver != null) driver.quit();
  }

  private String url(String path) { String p = Vars.resolve(path); return p.startsWith("http") ? p : BASE_URL + p; }
  private By text(String t) { return By.xpath("//*[contains(normalize-space(.), " + lit(t) + ") and not(*[contains(normalize-space(.), " + lit(t) + ")])]"); }
  private static String lit(String s) { return s.contains("'") ? "concat('" + s.replace("'", "', \\"'\\", '") + "')" : "'" + s + "'"; }
  private WebElement clickable(String name) {
    String n = lit(name);
    return wait.until(ExpectedConditions.elementToBeClickable(By.xpath("(//button[contains(normalize-space(.)," + n + ") or @aria-label=" + n + "] | //a[contains(normalize-space(.)," + n + ")] | //*[@role='button' or @role='tab' or @role='menuitem'][contains(normalize-space(.)," + n + ")] | //input[@type='submit' and @value=" + n + "])[1]")));
  }
  private WebElement field(String label) {
    String n = lit(label);
    List<WebElement> byLabel = driver.findElements(By.xpath("//label[contains(normalize-space(.)," + n + ")]"));
    for (WebElement l : byLabel) {
      String id = l.getAttribute("for");
      if (id != null && !id.isEmpty()) return driver.findElement(By.id(id));
      List<WebElement> inner = l.findElements(By.cssSelector("input,select,textarea"));
      if (!inner.isEmpty()) return inner.get(0);
    }
    return wait.until(ExpectedConditions.visibilityOfElementLocated(By.xpath("(//input|//textarea|//select)[@placeholder=" + n + " or @aria-label=" + n + " or @name=" + n + "][1]")));
  }
  private By role(String name, String role) {
    String n = lit(name);
    return switch (role.toLowerCase()) {
      case "heading" -> By.xpath("(//h1|//h2|//h3|//h4|//h5|//h6|//*[@role='heading'])[contains(normalize-space(.)," + n + ")]");
      case "link" -> By.xpath("//a[contains(normalize-space(.)," + n + ")]");
      case "checkbox" -> By.xpath("//input[@type='checkbox' and (@aria-label=" + n + " or @id=//label[contains(.," + n + ")]/@for)]");
      default -> By.xpath("(//button|//*[@role=" + lit(role.toLowerCase()) + "])[contains(normalize-space(.)," + n + ") or @aria-label=" + n + "]");
    };
  }

  @Given("I open the {string} page") public void open(String path) { driver.get(url(path)); }
  @Given("I am on the home page") public void home() { driver.get(url("/")); }
  @When("I reload the page") public void reload() { driver.navigate().refresh(); }
  @When("I go back") public void back() { driver.navigate().back(); }
  @When("I click {string}") public void click(String name) { clickable(Vars.resolve(name)).click(); }
  @When("I click the {string} {word}") public void clickRole(String name, String role) { wait.until(ExpectedConditions.elementToBeClickable(role(Vars.resolve(name), role))).click(); }
  @When("I click the element with test id {string}") public void clickTestId(String id) { driver.findElement(By.cssSelector("[data-testid='" + id + "']")).click(); }
  @When("I fill {string} with {string}") public void fill(String f, String v) { WebElement e = field(f); e.clear(); e.sendKeys(Vars.resolve(v)); }
  @When("I clear {string}") public void clear(String f) { field(f).clear(); }
  @When("I select {string} from {string}") public void select(String o, String f) { new Select(field(f)).selectByVisibleText(Vars.resolve(o)); }
  @When("I check {string}") public void check(String f) { WebElement e = field(f); if (!e.isSelected()) e.click(); }
  @When("I uncheck {string}") public void uncheck(String f) { WebElement e = field(f); if (e.isSelected()) e.click(); }
  @When("I press {string}") public void press(String key) { driver.switchTo().activeElement().sendKeys(Keys.valueOf(key.toUpperCase())); }
  @When("I hover over {string}") public void hover(String t) { new org.openqa.selenium.interactions.Actions(driver).moveToElement(driver.findElement(text(t))).perform(); }
  @When("I remember the text of {string} as {string}") public void remember(String id, String key) { Vars.put(key, driver.findElement(By.cssSelector("[data-testid='" + id + "']")).getText().trim()); }

  @Then("I should see {string}") public void see(String t) { wait.until(ExpectedConditions.visibilityOfElementLocated(text(Vars.resolve(t)))); }
  @Then("I should not see {string}") public void notSee(String t) { assertTrue(driver.findElements(text(Vars.resolve(t))).stream().noneMatch(WebElement::isDisplayed)); }
  @Then("I should see the {string} {word}") public void seeRole(String n, String r) { wait.until(ExpectedConditions.visibilityOfElementLocated(role(Vars.resolve(n), r))); }
  @Then("the {string} {word} should be disabled") public void disabled(String n, String r) { assertFalse(driver.findElement(role(n, r)).isEnabled()); }
  @Then("the {string} {word} should be enabled") public void enabled(String n, String r) { assertTrue(driver.findElement(role(n, r)).isEnabled()); }
  @Then("the element with test id {string} should contain {string}") public void testIdContains(String id, String t) { wait.until(ExpectedConditions.textToBePresentInElementLocated(By.cssSelector("[data-testid='" + id + "']"), Vars.resolve(t))); }
  @Then("{string} should have the value {string}") public void value(String f, String v) { assertEquals(field(f).getAttribute("value"), Vars.resolve(v)); }
  @Then("the URL should contain {string}") public void urlContains(String p) { wait.until(ExpectedConditions.urlContains(Vars.resolve(p))); }
  @Then("the page title should contain {string}") public void title(String t) { wait.until(ExpectedConditions.titleContains(t)); }
  @Then("I should see {int} {string} items") public void count(int n, String id) { assertEquals(driver.findElements(By.cssSelector("[data-testid='" + id + "']")).size(), n); }

  // API
  @Given("the request header {string} is {string}") public void header(String k, String v) { headers.put(k, Vars.resolve(v)); }
  @When("I send a {word} request to {string}") public void request(String m, String p) { response = RestAssured.given().headers(headers).request(m.toUpperCase(), url(p)); }
  @When("I send a {word} request to {string} with body:") public void requestBody(String m, String p, String body) { response = RestAssured.given().headers(headers).contentType("application/json").body(Vars.resolve(body)).request(m.toUpperCase(), url(p)); }
  @Then("the response status should be {int}") public void status(int s) { assertEquals(response.statusCode(), s); }
  @Then("the response body should contain {string}") public void bodyContains(String t) { assertTrue(response.asString().contains(Vars.resolve(t))); }
  @Then("the response field {string} should equal {string}") public void field(String f, String v) { assertEquals(String.valueOf(response.jsonPath().getString(f)), Vars.resolve(v)); }
  @Then("I remember the response field {string} as {string}") public void rememberField(String f, String k) { Vars.put(k, response.jsonPath().getString(f)); }
}
`;

// ── Cucumber.js (Selenium TS) / WebdriverIO / Cypress / Appium TS ─────────────
// WebdriverIO 9 publishes its types through package exports: bundler resolution, plus its global types.
const wdioTsconfig = `{ "compilerOptions": { "target": "ES2022", "module": "ESNext", "moduleResolution": "bundler", "strict": true, "esModuleInterop": true, "skipLibCheck": true, "noEmit": true, "types": ["node", "@wdio/globals/types", "@wdio/cucumber-framework"] } }\n`;
const tsconfig = `{ "compilerOptions": { "target": "ES2022", "module": "commonjs", "moduleResolution": "node", "strict": true, "esModuleInterop": true, "skipLibCheck": true, "types": ["node"] } }\n`;
const resolveTs = `export const vars: Record<string, string> = {};
export const resolve = (t: string) => t.replace(/<([\\w-]+)>/g, (m, k) => vars[k] ?? m).replace(/\\$\\{([A-Z0-9_]+)\\}/g, (m, k) => process.env[k] ?? m);
`;
const seleniumTsSteps = (c: ExportContext) => `import { Before, After, Given, When, Then, setDefaultTimeout } from '@cucumber/cucumber';
import { Builder, By, Key, until, WebDriver, WebElement } from 'selenium-webdriver';
import chrome from 'selenium-webdriver/chrome';
import assert from 'node:assert/strict';
import { resolve, vars } from './resolve';

setDefaultTimeout(60_000);
const BASE = process.env.BASE_URL ?? '${c.baseUrl || 'http://localhost:3000'}';
let driver: WebDriver;
let response: { status: number; body: any } | undefined;
const headers: Record<string, string> = {};
const url = (p: string) => (resolve(p).startsWith('http') ? resolve(p) : BASE + resolve(p));
const q = (s: string) => (s.includes("'") ? \`concat('\${s.split("'").join("', \\"'\\", '")}')\` : \`'\${s}'\`);
const byText = (t: string) => By.xpath(\`//*[contains(normalize-space(.), \${q(t)}) and not(*[contains(normalize-space(.), \${q(t)})])]\`);
const clickable = (n: string) => By.xpath(\`(//button[contains(normalize-space(.),\${q(n)}) or @aria-label=\${q(n)}] | //a[contains(normalize-space(.),\${q(n)})] | //*[@role='button' or @role='tab' or @role='menuitem'][contains(normalize-space(.),\${q(n)})])[1]\`);
async function field(label: string): Promise<WebElement> {
  const labels = await driver.findElements(By.xpath(\`//label[contains(normalize-space(.),\${q(label)})]\`));
  for (const l of labels) { const id = await l.getAttribute('for'); if (id) return driver.findElement(By.id(id)); const inner = await l.findElements(By.css('input,select,textarea')); if (inner[0]) return inner[0]; }
  return driver.wait(until.elementLocated(By.xpath(\`(//input|//textarea|//select)[@placeholder=\${q(label)} or @aria-label=\${q(label)} or @name=\${q(label)}][1]\`)), 10_000);
}
const role = (n: string, r: string) => (r === 'heading' ? By.xpath(\`(//h1|//h2|//h3|//h4|//*[@role='heading'])[contains(normalize-space(.),\${q(n)})]\`) : r === 'link' ? By.xpath(\`//a[contains(normalize-space(.),\${q(n)})]\`) : By.xpath(\`(//button|//*[@role='\${r}'])[contains(normalize-space(.),\${q(n)}) or @aria-label=\${q(n)}]\`));

Before(async () => {
  const options = new chrome.Options();
  if (process.env.HEADLESS !== 'false') options.addArguments('--headless=new');
  driver = await new Builder().forBrowser('chrome').setChromeOptions(options).build(); Object.keys(vars).forEach((k) => delete vars[k]); });
After(async function () { await driver?.quit(); });

Given('I open the {string} page', async (p: string) => { await driver.get(url(p)); });
Given('I am on the home page', async () => { await driver.get(url('/')); });
When('I reload the page', async () => { await driver.navigate().refresh(); });
When('I go back', async () => { await driver.navigate().back(); });
When('I click {string}', async (n: string) => { await (await driver.wait(until.elementLocated(clickable(resolve(n))), 10_000)).click(); });
When('I click the {string} {word}', async (n: string, r: string) => { await (await driver.wait(until.elementLocated(role(resolve(n), r.toLowerCase())), 10_000)).click(); });
When('I click the element with test id {string}', async (id: string) => { await driver.findElement(By.css(\`[data-testid="\${id}"]\`)).click(); });
When('I fill {string} with {string}', async (f: string, v: string) => { const e = await field(f); await e.clear(); await e.sendKeys(resolve(v)); });
When('I clear {string}', async (f: string) => { await (await field(f)).clear(); });
When('I select {string} from {string}', async (o: string, f: string) => { await (await field(f)).findElement(By.xpath(\`.//option[normalize-space(.)=\${q(resolve(o))}]\`)).click(); });
When('I check {string}', async (f: string) => { const e = await field(f); if (!(await e.isSelected())) await e.click(); });
When('I uncheck {string}', async (f: string) => { const e = await field(f); if (await e.isSelected()) await e.click(); });
When('I press {string}', async (k: string) => { await driver.switchTo().activeElement().sendKeys((Key as any)[k.toUpperCase()] ?? k); });
When('I hover over {string}', async (t: string) => { await driver.actions().move({ origin: await driver.findElement(byText(t)) }).perform(); });
When('I remember the text of {string} as {string}', async (id: string, k: string) => { vars[k] = (await driver.findElement(By.css(\`[data-testid="\${id}"]\`)).getText()).trim(); });
Then('I should see {string}', async (t: string) => { await driver.wait(until.elementIsVisible(await driver.wait(until.elementLocated(byText(resolve(t))), 10_000)), 10_000); });
Then('I should not see {string}', async (t: string) => { for (const e of await driver.findElements(byText(resolve(t)))) assert.equal(await e.isDisplayed(), false); });
Then('I should see the {string} {word}', async (n: string, r: string) => { await driver.wait(until.elementLocated(role(resolve(n), r.toLowerCase())), 10_000); });
Then('the {string} {word} should be disabled', async (n: string, r: string) => { assert.equal(await driver.findElement(role(n, r.toLowerCase())).isEnabled(), false); });
Then('the {string} {word} should be enabled', async (n: string, r: string) => { assert.equal(await driver.findElement(role(n, r.toLowerCase())).isEnabled(), true); });
Then('the element with test id {string} should contain {string}', async (id: string, t: string) => { assert.ok((await driver.findElement(By.css(\`[data-testid="\${id}"]\`)).getText()).includes(resolve(t))); });
Then('{string} should have the value {string}', async (f: string, v: string) => { assert.equal(await (await field(f)).getAttribute('value'), resolve(v)); });
Then('the URL should contain {string}', async (p: string) => { await driver.wait(until.urlContains(resolve(p)), 10_000); });
Then('the page title should contain {string}', async (t: string) => { await driver.wait(until.titleContains(t), 10_000); });
Then('I should see {int} {string} items', async (n: number, id: string) => { assert.equal((await driver.findElements(By.css(\`[data-testid="\${id}"]\`))).length, n); });
Given('the request header {string} is {string}', (k: string, v: string) => { headers[k] = resolve(v); });
When('I send a {word} request to {string}', async (m: string, p: string) => { const r = await fetch(url(p), { method: m.toUpperCase(), headers }); response = { status: r.status, body: await r.json().catch(() => null) }; });
When('I send a {word} request to {string} with body:', async (m: string, p: string, b: string) => { const r = await fetch(url(p), { method: m.toUpperCase(), headers: { 'content-type': 'application/json', ...headers }, body: resolve(b) }); response = { status: r.status, body: await r.json().catch(() => null) }; });
Then('the response status should be {int}', (s: number) => { assert.equal(response?.status, s); });
Then('the response body should contain {string}', (t: string) => { assert.ok(JSON.stringify(response?.body).includes(resolve(t))); });
Then('the response field {string} should equal {string}', (f: string, v: string) => { assert.equal(String(f.split('.').reduce((o: any, k) => o?.[k], response?.body)), resolve(v)); });
Then('I remember the response field {string} as {string}', (f: string, k: string) => { vars[k] = String(f.split('.').reduce((o: any, k2) => o?.[k2], response?.body)); });
`;

const cypressSteps = `import { Given, When, Then } from '@badeball/cypress-cucumber-preprocessor';

const vars: Record<string, string> = {};
const r = (t: string) => t.replace(/<([\\w-]+)>/g, (m, k) => vars[k] ?? m).replace(/\\$\\{([A-Z0-9_]+)\\}/g, (m, k) => Cypress.env(k) ?? m);
const field = (label: string) => cy.contains('label', label).then(($l) => ($l.attr('for') ? cy.get(\`#\${$l.attr('for')}\`) : cy.wrap($l).find('input,select,textarea').first()));
const clickable = (n: string) => cy.contains('button, a, [role=button], [role=tab], [role=menuitem], input[type=submit]', n);
const role = (n: string, ro: string) => (ro === 'heading' ? cy.contains('h1,h2,h3,h4,h5,h6,[role=heading]', n) : ro === 'link' ? cy.contains('a', n) : cy.contains(\`button, [role=\${ro}]\`, n));
let response: Cypress.Response<any> | undefined;
const headers: Record<string, string> = {};

Given('I open the {string} page', (p: string) => { cy.visit(r(p)); });
Given('I am on the home page', () => { cy.visit('/'); });
When('I reload the page', () => { cy.reload(); });
When('I go back', () => { cy.go('back'); });
When('I click {string}', (n: string) => { clickable(r(n)).click(); });
When('I click the {string} {word}', (n: string, ro: string) => { role(r(n), ro.toLowerCase()).click(); });
When('I click the element with test id {string}', (id: string) => { cy.get(\`[data-testid="\${id}"]\`).click(); });
When('I fill {string} with {string}', (f: string, v: string) => { cy.get(\`[placeholder="\${f}"], [aria-label="\${f}"]\`).its('length').then((n) => (n ? cy.get(\`[placeholder="\${f}"], [aria-label="\${f}"]\`).first() : field(f)).clear().type(r(v))); });
When('I clear {string}', (f: string) => { field(f).clear(); });
When('I select {string} from {string}', (o: string, f: string) => { field(f).select(r(o)); });
When('I check {string}', (f: string) => { field(f).check(); });
When('I uncheck {string}', (f: string) => { field(f).uncheck(); });
When('I press {string}', (k: string) => { cy.focused().type(\`{\${k.toLowerCase()}}\`); });
When('I hover over {string}', (t: string) => { cy.contains(t).trigger('mouseover'); });
When('I remember the text of {string} as {string}', (id: string, k: string) => { cy.get(\`[data-testid="\${id}"]\`).invoke('text').then((t) => { vars[k] = t.trim(); }); });
Then('I should see {string}', (t: string) => { cy.contains(r(t)).should('be.visible'); });
Then('I should not see {string}', (t: string) => { cy.contains(r(t)).should('not.exist'); });
Then('I should see the {string} {word}', (n: string, ro: string) => { role(r(n), ro.toLowerCase()).should('be.visible'); });
Then('the {string} {word} should be disabled', (n: string, ro: string) => { role(n, ro.toLowerCase()).should('be.disabled'); });
Then('the {string} {word} should be enabled', (n: string, ro: string) => { role(n, ro.toLowerCase()).should('be.enabled'); });
Then('the element with test id {string} should contain {string}', (id: string, t: string) => { cy.get(\`[data-testid="\${id}"]\`).should('contain.text', r(t)); });
Then('{string} should have the value {string}', (f: string, v: string) => { field(f).should('have.value', r(v)); });
Then('the URL should contain {string}', (p: string) => { cy.url().should('include', r(p)); });
Then('the page title should contain {string}', (t: string) => { cy.title().should('include', t); });
Then('I should see {int} {string} items', (n: number, id: string) => { cy.get(\`[data-testid="\${id}"]\`).should('have.length', n); });
Given('the request header {string} is {string}', (k: string, v: string) => { headers[k] = r(v); });
When('I send a {word} request to {string}', (m: string, p: string) => { cy.request({ method: m.toUpperCase(), url: r(p), headers, failOnStatusCode: false }).then((res) => { response = res; }); });
When('I send a {word} request to {string} with body:', (m: string, p: string, b: string) => { cy.request({ method: m.toUpperCase(), url: r(p), headers, body: JSON.parse(r(b)), failOnStatusCode: false }).then((res) => { response = res; }); });
Then('the response status should be {int}', (s: number) => { cy.then(() => expect(response?.status).to.eq(s)); });
Then('the response body should contain {string}', (t: string) => { cy.then(() => expect(JSON.stringify(response?.body)).to.include(r(t))); });
Then('the response field {string} should equal {string}', (f: string, v: string) => { cy.then(() => expect(String(f.split('.').reduce((o: any, k) => o?.[k], response?.body))).to.eq(r(v))); });
Then('I remember the response field {string} as {string}', (f: string, k: string) => { cy.then(() => { vars[k] = String(f.split('.').reduce((o: any, k2) => o?.[k2], response?.body)); }); });
`;

const wdioWebSteps = `import { Given, When, Then } from '@wdio/cucumber-framework';
import { browser, $, $$, expect } from '@wdio/globals';
import { resolve as r, vars } from './resolve';

const field = async (label: string) => {
  const byAria = await $(\`[aria-label="\${label}"], [placeholder="\${label}"], [name="\${label}"]\`);
  if (await byAria.isExisting()) return byAria;
  const l = await $(\`label*=\${label}\`);
  const id = await l.getAttribute('for');
  return id ? $(\`#\${id}\`) : l.$('input,select,textarea');
};
const clickable = (n: string) => $(\`//*[self::button or self::a or @role='button' or @role='tab' or @role='menuitem'][contains(normalize-space(.), "\${n}") or @aria-label="\${n}"]\`);
const role = (n: string, ro: string) => (ro === 'heading' ? $(\`//*[self::h1 or self::h2 or self::h3 or self::h4 or @role='heading'][contains(normalize-space(.), "\${n}")]\`) : ro === 'link' ? $(\`a*=\${n}\`) : $(\`//*[self::button or @role='\${ro}'][contains(normalize-space(.), "\${n}") or @aria-label="\${n}"]\`));
let response: { status: number; body: any } | undefined;
const headers: Record<string, string> = {};

Given('I open the {string} page', async (p: string) => { await browser.url(r(p)); });
Given('I am on the home page', async () => { await browser.url('/'); });
When('I reload the page', async () => { await browser.refresh(); });
When('I go back', async () => { await browser.back(); });
When('I click {string}', async (n: string) => { await clickable(r(n)).click(); });
When('I click the {string} {word}', async (n: string, ro: string) => { await role(r(n), ro.toLowerCase()).click(); });
When('I click the element with test id {string}', async (id: string) => { await $(\`[data-testid="\${id}"]\`).click(); });
When('I fill {string} with {string}', async (f: string, v: string) => { await (await field(f)).setValue(r(v)); });
When('I clear {string}', async (f: string) => { await (await field(f)).clearValue(); });
When('I select {string} from {string}', async (o: string, f: string) => { await (await field(f)).selectByVisibleText(r(o)); });
When('I check {string}', async (f: string) => { const e = await field(f); if (!(await e.isSelected())) await e.click(); });
When('I uncheck {string}', async (f: string) => { const e = await field(f); if (await e.isSelected()) await e.click(); });
When('I press {string}', async (k: string) => { await browser.keys(k); });
When('I hover over {string}', async (t: string) => { await $(\`*=\${t}\`).moveTo(); });
When('I remember the text of {string} as {string}', async (id: string, k: string) => { vars[k] = (await $(\`[data-testid="\${id}"]\`).getText()).trim(); });
Then('I should see {string}', async (t: string) => { await expect($(\`//*[contains(normalize-space(.), "\${r(t)}") and not(*[contains(normalize-space(.), "\${r(t)}")])]\`)).toBeDisplayed(); });
Then('I should not see {string}', async (t: string) => { await expect($(\`//*[contains(normalize-space(.), "\${r(t)}") and not(*[contains(normalize-space(.), "\${r(t)}")])]\`)).not.toBeDisplayed(); });
Then('I should see the {string} {word}', async (n: string, ro: string) => { await expect(role(r(n), ro.toLowerCase())).toBeDisplayed(); });
Then('the {string} {word} should be disabled', async (n: string, ro: string) => { await expect(role(n, ro.toLowerCase())).toBeDisabled(); });
Then('the {string} {word} should be enabled', async (n: string, ro: string) => { await expect(role(n, ro.toLowerCase())).toBeEnabled(); });
Then('the element with test id {string} should contain {string}', async (id: string, t: string) => { await expect($(\`[data-testid="\${id}"]\`)).toHaveText(expect.stringContaining(r(t))); });
Then('{string} should have the value {string}', async (f: string, v: string) => { await expect(await field(f)).toHaveValue(r(v)); });
Then('the URL should contain {string}', async (p: string) => { await expect(browser).toHaveUrl(expect.stringContaining(r(p))); });
Then('the page title should contain {string}', async (t: string) => { await expect(browser).toHaveTitle(expect.stringContaining(t)); });
Then('I should see {int} {string} items', async (n: number, id: string) => { await expect($$(\`[data-testid="\${id}"]\`)).toBeElementsArrayOfSize(n); });
Given('the request header {string} is {string}', (k: string, v: string) => { headers[k] = r(v); });
When('I send a {word} request to {string}', async (m: string, p: string) => { const res = await fetch(new URL(r(p), browser.options.baseUrl), { method: m.toUpperCase(), headers }); response = { status: res.status, body: await res.json().catch(() => null) }; });
When('I send a {word} request to {string} with body:', async (m: string, p: string, b: string) => { const res = await fetch(new URL(r(p), browser.options.baseUrl), { method: m.toUpperCase(), headers: { 'content-type': 'application/json', ...headers }, body: r(b) }); response = { status: res.status, body: await res.json().catch(() => null) }; });
Then('the response status should be {int}', (s: number) => { expect(response?.status).toBe(s); });
Then('the response body should contain {string}', (t: string) => { expect(JSON.stringify(response?.body)).toContain(r(t)); });
Then('the response field {string} should equal {string}', (f: string, v: string) => { expect(String(f.split('.').reduce((o: any, k) => o?.[k], response?.body))).toBe(r(v)); });
Then('I remember the response field {string} as {string}', (f: string, k: string) => { vars[k] = String(f.split('.').reduce((o: any, k2) => o?.[k2], response?.body)); });
`;

const appiumTsSteps = `import { Given, When, Then } from '@wdio/cucumber-framework';
import { driver, expect } from '@wdio/globals';
import { resolve as r } from './resolve';

const isAndroid = () => driver.isAndroid;
const byText = (t: string) => (isAndroid() ? \`android=new UiSelector().textContains("\${t}")\` : \`-ios predicate string:label CONTAINS "\${t}" OR value CONTAINS "\${t}"\`);
async function find(t: string) {
  const byId = await driver.$(\`~\${t}\`);
  if (await byId.isExisting()) return byId;
  const el = await driver.$(byText(t));
  await el.waitForExist({ timeout: 15_000, timeoutMsg: \`No element with accessibility id or text "\${t}"\` });
  return el;
}

Given('the app is launched', async () => { expect(await driver.getPageSource()).toBeTruthy(); });
When('I tap {string}', async (t: string) => { await (await find(r(t))).click(); });
When('I type {string} into {string}', async (v: string, t: string) => { await (await find(r(t))).setValue(r(v)); });
When('I clear {string}', async (t: string) => { await (await find(t)).clearValue(); });
When('I swipe {word}', async (dir: string) => {
  const { width, height } = await driver.getWindowSize();
  const m: Record<string, number[]> = { up: [width / 2, height * 0.75, width / 2, height * 0.25], down: [width / 2, height * 0.25, width / 2, height * 0.75], left: [width * 0.85, height / 2, width * 0.15, height / 2], right: [width * 0.15, height / 2, width * 0.85, height / 2] };
  const [x1, y1, x2, y2] = m[dir.toLowerCase()].map(Math.round);
  await driver.action('pointer', { parameters: { pointerType: 'touch' } }).move({ x: x1, y: y1 }).down().move({ x: x2, y: y2, duration: 300 }).up().perform();
});
When('I press the back button', async () => { await driver.back(); });
When('I hide the keyboard', async () => { if (await driver.isKeyboardShown()) await driver.hideKeyboard(); });
Then('I should see {string}', async (t: string) => { await expect(await find(r(t))).toBeDisplayed(); });
Then('I should not see {string}', async (t: string) => { expect(await (await driver.$(\`~\${t}\`)).isExisting()).toBe(false); });
Then('the app should not crash', async () => { expect(await driver.getPageSource()).not.toMatch(/has stopped|keeps stopping|isn't responding/i); });
`;

const appiumJavaSteps = `package steps;

import io.appium.java_client.AppiumBy;
import io.appium.java_client.AppiumDriver;
import io.appium.java_client.android.AndroidDriver;
import io.appium.java_client.android.options.UiAutomator2Options;
import io.appium.java_client.ios.IOSDriver;
import io.appium.java_client.ios.options.XCUITestOptions;
import io.cucumber.java.After;
import io.cucumber.java.Before;
import io.cucumber.java.en.*;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.WebDriverWait;
import java.net.URL;
import java.time.Duration;
import static org.testng.Assert.*;

/** Appium implementation of the TestForge shared mobile step vocabulary. PLATFORM=android|ios, APP=path to .apk/.app/.ipa. */
public class MobileSteps {
  private AppiumDriver driver;
  private boolean android;

  @Before public void start() throws Exception {
    android = !"ios".equalsIgnoreCase(System.getenv().getOrDefault("PLATFORM", "android"));
    URL server = new URL(System.getenv().getOrDefault("APPIUM_URL", "http://127.0.0.1:4723"));
    String app = System.getenv("APP");
    if (android) {
      UiAutomator2Options o = new UiAutomator2Options().setDeviceName(System.getenv().getOrDefault("DEVICE", "Android Emulator"));
      if (app != null) o.setApp(app);
      driver = new AndroidDriver(server, o);
    } else {
      XCUITestOptions o = new XCUITestOptions().setDeviceName(System.getenv().getOrDefault("DEVICE", "iPhone 15"));
      if (app != null) o.setApp(app);
      driver = new IOSDriver(server, o);
    }
    Vars.clear();
  }
  @After public void stop() { if (driver != null) driver.quit(); }

  private WebElement find(String t) {
    return new WebDriverWait(driver, Duration.ofSeconds(15)).until(d -> {
      var byId = d.findElements(AppiumBy.accessibilityId(t));
      if (!byId.isEmpty()) return byId.get(0);
      var byText = d.findElements(android ? AppiumBy.androidUIAutomator("new UiSelector().textContains(\\"" + t + "\\")") : AppiumBy.iOSNsPredicateString("label CONTAINS '" + t + "' OR value CONTAINS '" + t + "'"));
      return byText.isEmpty() ? null : byText.get(0);
    });
  }

  @Given("the app is launched") public void launched() { assertNotNull(driver.getPageSource()); }
  @When("I tap {string}") public void tap(String t) { find(Vars.resolve(t)).click(); }
  @When("I type {string} into {string}") public void type(String v, String t) { find(Vars.resolve(t)).sendKeys(Vars.resolve(v)); }
  @When("I clear {string}") public void clear(String t) { find(t).clear(); }
  @When("I press the back button") public void back() { driver.navigate().back(); }
  @Then("I should see {string}") public void see(String t) { assertTrue(find(Vars.resolve(t)).isDisplayed()); }
  @Then("I should not see {string}") public void notSee(String t) { assertTrue(driver.findElements(AppiumBy.accessibilityId(t)).isEmpty()); }
  @Then("the app should not crash") public void noCrash() { assertFalse(driver.getPageSource().matches("(?s).*(has stopped|keeps stopping|isn't responding).*")); }
}
`;

/** Files (path → content) for a target, excluding features (added by the caller under featuresDir). */
export function scaffold(target: ExportTarget, c: ExportContext): { files: Record<string, string>; featuresDir: string; referenceDir: string } {
  const pkg = (deps: Record<string, string>, scripts: Record<string, string>) => JSON.stringify({ name: `${c.slug}-tests`, private: true, version: '1.0.0', scripts, devDependencies: deps }, null, 2) + '\n';
  switch (target) {
    case 'playwright':
      return {
        featuresDir: 'features', referenceDir: 'steps/project',
        files: {
          'package.json': pkg({ '@playwright/test': '^1.49.1', 'playwright-bdd': '^9.2.1', '@axe-core/playwright': '^4.10.0', 'typescript': '^5.7.2', '@types/node': '^22.10.0' }, { test: 'bddgen && playwright test', 'test:headed': 'bddgen && playwright test --headed' }),
          'playwright.config.ts': `import { defineConfig, devices } from '@playwright/test';\nimport { defineBddConfig } from 'playwright-bdd';\n\nconst testDir = defineBddConfig({ features: 'features/**/*.feature', steps: ['steps/**/*.ts', 'fixtures.ts'] });\n\nexport default defineConfig({\n  testDir,\n  grepInvert: /@draft/,\n  use: { baseURL: process.env.BASE_URL ?? '${c.baseUrl}', testIdAttribute: 'data-testid', trace: 'on-first-retry', screenshot: 'only-on-failure' },\n  reporter: [['list'], ['html', { open: 'never' }]],\n  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }, { name: 'firefox', use: devices['Desktop Firefox'] }, { name: 'webkit', use: devices['Desktop Safari'] }],\n});\n`,
          'tsconfig.json': tsconfig,
          'README.md': readme(c, 'Playwright + Cucumber', 'npm install\nnpx playwright install\nnpm test'),
        },
      };
    case 'selenium-java':
      return {
        featuresDir: 'src/test/resources/features', referenceDir: 'reference/playwright-steps',
        files: {
          'pom.xml': pomJava(c), 'testng.xml': testngXml,
          'src/test/java/runner/RunCucumberTest.java': javaRunner, 'src/test/java/steps/Vars.java': javaHelpers, 'src/test/java/steps/CommonSteps.java': seleniumJavaSteps(c),
          'README.md': readme(c, 'Selenium 4 + Cucumber-JVM + TestNG', 'mvn test                      # headless Chrome\nHEADLESS=false mvn test       # watch it run\nmvn test -Dcucumber.filter.tags="@smoke"'),
        },
      };
    case 'selenium-ts':
      return {
        featuresDir: 'features', referenceDir: 'reference/playwright-steps',
        files: {
          'package.json': pkg({ '@cucumber/cucumber': '^11.1.0', 'selenium-webdriver': '^4.27.0', '@types/selenium-webdriver': '^4.1.27', 'ts-node': '^10.9.2', 'typescript': '^5.7.2', '@types/node': '^22.10.0' }, { test: 'cucumber-js' }),
          'cucumber.js': `module.exports = { default: { requireModule: ['ts-node/register'], require: ['steps/**/*.ts'], paths: ['features/**/*.feature'], tags: 'not @draft', format: ['progress', 'html:reports/cucumber.html'], parallel: 2 } };\n`,
          'tsconfig.json': tsconfig, 'steps/resolve.ts': resolveTs, 'steps/common.steps.ts': seleniumTsSteps(c),
          'README.md': readme(c, 'Selenium WebDriver + Cucumber.js', 'npm install\nnpm test'),
        },
      };
    case 'cypress':
      return {
        featuresDir: 'cypress/e2e', referenceDir: 'reference/playwright-steps',
        files: {
          'package.json': pkg({ 'cypress': '^13.16.0', '@badeball/cypress-cucumber-preprocessor': '^21.0.3', '@bahmutov/cypress-esbuild-preprocessor': '^2.2.4', 'esbuild': '^0.24.0', 'typescript': '^5.7.2' }, { test: 'cypress run', open: 'cypress open' }),
          'cypress.config.ts': `import { defineConfig } from 'cypress';\nimport createBundler from '@bahmutov/cypress-esbuild-preprocessor';\nimport { addCucumberPreprocessorPlugin } from '@badeball/cypress-cucumber-preprocessor';\nimport { createEsbuildPlugin } from '@badeball/cypress-cucumber-preprocessor/esbuild';\n\nexport default defineConfig({\n  e2e: {\n    baseUrl: process.env.BASE_URL ?? '${c.baseUrl}',\n    specPattern: 'cypress/e2e/**/*.feature',\n    async setupNodeEvents(on, config) {\n      await addCucumberPreprocessorPlugin(on, config);\n      on('file:preprocessor', createBundler({ plugins: [createEsbuildPlugin(config)] }));\n      return config;\n    },\n  },\n});\n`,
          '.cypress-cucumber-preprocessorrc.json': JSON.stringify({ stepDefinitions: 'cypress/support/step_definitions/**/*.ts', filterSpecs: true, omitFiltered: true }, null, 2) + '\n',
          'cypress/support/e2e.ts': '// Global Cypress setup\n',
          'cypress/support/step_definitions/common.steps.ts': cypressSteps,
          'tsconfig.json': `{ "compilerOptions": { "target": "ES2022", "lib": ["ES2022", "DOM"], "types": ["cypress", "node"], "strict": true, "esModuleInterop": true, "skipLibCheck": true, "moduleResolution": "bundler", "module": "ESNext" } }\n`,
          'README.md': readme(c, 'Cypress + Cucumber', 'npm install\nnpx cypress run --env TAGS="not @draft"'),
        },
      };
    case 'webdriverio':
      return {
        featuresDir: 'features', referenceDir: 'reference/playwright-steps',
        files: {
          'package.json': pkg({ '@wdio/cli': '^9.4.0', '@wdio/local-runner': '^9.4.0', '@wdio/cucumber-framework': '^9.4.0', '@wdio/spec-reporter': '^9.4.0', '@wdio/globals': '^9.4.0', 'typescript': '^5.7.2', 'ts-node': '^10.9.2', '@types/node': '^22.10.0' }, { test: 'wdio run wdio.conf.ts' }),
          'wdio.conf.ts': `export const config: WebdriverIO.Config = {\n  runner: 'local',\n  specs: ['./features/**/*.feature'],\n  maxInstances: 4,\n  baseUrl: process.env.BASE_URL ?? '${c.baseUrl}',\n  capabilities: [{ browserName: 'chrome', 'goog:chromeOptions': { args: process.env.HEADLESS === 'false' ? [] : ['--headless=new'] } }],\n  framework: 'cucumber',\n  reporters: ['spec'],\n  cucumberOpts: { require: ['./steps/**/*.ts'], tagExpression: 'not @draft', timeout: 60000 },\n};\n`,
          'tsconfig.json': wdioTsconfig, 'steps/resolve.ts': resolveTs, 'steps/common.steps.ts': wdioWebSteps,
          'README.md': readme(c, 'WebdriverIO + Cucumber', 'npm install\nnpm test'),
        },
      };
    case 'appium-ts':
      return {
        featuresDir: 'features', referenceDir: 'reference/playwright-steps',
        files: {
          'package.json': pkg({ '@wdio/cli': '^9.4.0', '@wdio/local-runner': '^9.4.0', '@wdio/cucumber-framework': '^9.4.0', '@wdio/appium-service': '^9.4.0', '@wdio/spec-reporter': '^9.4.0', '@wdio/globals': '^9.4.0', 'appium': '^2.13.0', 'typescript': '^5.7.2', 'ts-node': '^10.9.2', '@types/node': '^22.10.0' }, { 'test:android': 'PLATFORM=android wdio run wdio.conf.ts', 'test:ios': 'PLATFORM=ios wdio run wdio.conf.ts' }),
          'wdio.conf.ts': `const ios = process.env.PLATFORM === 'ios';\nexport const config: WebdriverIO.Config = {\n  runner: 'local',\n  port: 4723,\n  specs: ['./features/**/*.feature'],\n  maxInstances: 1,\n  services: ['appium'],\n  capabilities: [ios\n    ? { platformName: 'iOS', 'appium:automationName': 'XCUITest', 'appium:deviceName': process.env.DEVICE ?? 'iPhone 15', ${c.iosBundleId ? `'appium:bundleId': '${c.iosBundleId}', ` : ''}'appium:app': process.env.APP }\n    : { platformName: 'Android', 'appium:automationName': 'UiAutomator2', 'appium:deviceName': process.env.DEVICE ?? 'Android Emulator', ${c.androidPackage ? `'appium:appPackage': '${c.androidPackage}', ` : ''}${c.androidActivity ? `'appium:appActivity': '${c.androidActivity}', ` : ''}'appium:app': process.env.APP }],\n  framework: 'cucumber',\n  reporters: ['spec'],\n  cucumberOpts: { require: ['./steps/**/*.ts'], tagExpression: ios ? 'not @draft and not @android' : 'not @draft and not @ios', timeout: 300000 },\n};\n`,
          'tsconfig.json': wdioTsconfig, 'steps/resolve.ts': resolveTs, 'steps/mobile.steps.ts': appiumTsSteps,
          'README.md': readme(c, 'Appium 2 + WebdriverIO + Cucumber', 'npm install\nnpx appium driver install uiautomator2   # Android\nnpx appium driver install xcuitest       # iOS (macOS)\nAPP=/path/app.apk npm run test:android'),
        },
      };
    case 'appium-java':
      return {
        featuresDir: 'src/test/resources/features', referenceDir: 'reference/playwright-steps',
        files: {
          'pom.xml': pomJava(c, '\n    <dependency><groupId>io.appium</groupId><artifactId>java-client</artifactId><version>9.3.0</version></dependency>'), 'testng.xml': testngXml.replace('parallel="methods" thread-count="4" data-provider-thread-count="4"', 'parallel="none"'),
          'src/test/java/runner/RunCucumberTest.java': javaRunner.replace('@DataProvider(parallel = true)', '@DataProvider(parallel = false)'), 'src/test/java/steps/Vars.java': javaHelpers, 'src/test/java/steps/MobileSteps.java': appiumJavaSteps,
          'README.md': readme(c, 'Appium java-client + Cucumber-JVM', 'appium &   # Appium 2 server with uiautomator2 / xcuitest drivers\nPLATFORM=android APP=/path/app.apk mvn test\nPLATFORM=ios APP=/path/App.app mvn test'),
        },
      };
  }
}
