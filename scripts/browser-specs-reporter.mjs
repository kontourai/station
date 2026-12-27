// Playwright reporter for .github/workflows/browser-specs.yml: one line of JSON
// for the planned tests of a run and one for each finished test, appended to
// BROWSER_SPECS_RESULTS. The E2E runner deletes the results of a green run, so
// they are kept outside its folder. The branch's runner loads main's copy of
// this file, which therefore uses nothing of the repository.
import { appendFileSync } from 'node:fs';
import { relative, sep } from 'node:path';

const fileOf = (test) =>
  relative(process.cwd(), test.location.file).split(sep).join('/');

export default class BrowserSpecsReporter {
  #write(entry) {
    appendFileSync(
      process.env.BROWSER_SPECS_RESULTS,
      `${JSON.stringify(entry)}\n`,
    );
  }

  onBegin(_config, suite) {
    for (const test of suite.allTests())
      this.#write({ planned: test.id, file: fileOf(test) });
  }

  onTestEnd(test, result) {
    // Cut off by a limit or a signal: planned, but not finished.
    if (result.status === 'interrupted') return;
    this.#write({
      finished: test.id,
      file: fileOf(test),
      title: test.title,
      outcome: test.outcome(),
      error: result.error?.message,
    });
  }

  printsToStdio() {
    return false;
  }
}
