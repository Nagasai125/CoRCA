"""Run from the repo root: python -m e2e.check_sparse_browser"""
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from scripts.defense import local_app


CASE_ID = '61d2b5e0442d43afa982ea436f0782c9'
OLDER_ID = '5' * 32
CASE = dict(case_id=CASE_ID, diagnosis_id=CASE_ID, fault_type='multi-cause',
            truth=['checkout', 'database'], predicted=['frontend'], outcome='fault',
            status='diagnosed', seconds=7)
COHORT = dict(id='a6f8' * 16 + ':reviewed', method='corca', evidence_kind='operator_review',
              provider='prometheus', threshold_mode='fixed', tau=3, normal_seconds=300,
              anomaly_seconds=60, cases=1, case_details=[CASE], faults=1, healthy=0,
              unavailable=0, tp=1, fn=0, fp=0, tn=0, metrics=[])


def check(browser, url, output, multi, width):
    page = browser.new_page(viewport={'width': width, 'height': 950})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    runs = []
    if multi:
        for i in (1, 2):
            cases = [dict(CASE, diagnosis_id=OLDER_ID if i == 1 else CASE_ID,
                          predicted=CASE['truth'] if i == 1 else CASE['predicted']),
                     dict(CASE, case_id='second-window', diagnosis_id=None, truth=['cache'], predicted=['cache'], seconds=17)]
            runs.append(dict(id=i, kind='diagnosis', name=f'Fixture run {i}', run_key=f'run:{i}',
                             dataset_id='same-incidents', scope='frozen', evidence_kind='labelled',
                             completed_at=f'2026-01-0{i}T12:00:00Z', cases=cases, case_count=2,
                             metrics=[], gates=[], limitations=[], gate_status='not_assessed'))
    page.route('**/v1/evaluations?kind=diagnosis', lambda r: r.fulfill(json={'runs': runs}))
    page.route('**/v1/diagnosis-evaluations', lambda r: r.fulfill(json=dict(
        cohorts=[] if multi else [COHORT], pending_count=0, pending=[], recent=[])))
    job = dict(id=CASE_ID, method='corca', inject_time=1767225600, window=[1767225300, 1767225660], status='done',
               result=dict(status='diagnosed', root_causes=CASE['predicted']))
    older = dict(job, id=OLDER_ID, result=dict(status='diagnosed', root_causes=CASE['truth']))
    page.route('**/v1/diagnoses?limit=200', lambda r: r.fulfill(json=[job, older] if multi else [job]))
    for endpoint in ('evidence', 'review', 'uncertainty'):
        page.route(f'**/v1/diagnoses/*/{endpoint}', lambda r: r.fulfill(json={}))
    page.goto(url + '/app?view=quality')
    run = page.get_by_label('Evaluation run', exact=True)
    expect(run.locator('option')).to_have_count(2 if multi else 1)
    expect(page.get_by_role('heading', name='Exact cause matches: ' +
                            ('1 of 2 fault incidents' if multi else '0 of 1 fault incident'))).to_be_visible()
    dashboard = page.locator('.ref-evaluations')
    dashboard.get_by_text('Detailed metrics and charts', exact=True).click()
    timing = dashboard.locator('.ref-duration')
    if multi:
        chart = timing.get_by_role('img', name='Time to result distribution: 2 measured runs, median 12.0 seconds, p90 16.0 seconds')
        expect(chart).to_be_visible()
        expect(chart.locator('rect:has(title):not([height="0"])')).to_have_count(2)
    else:
        expect(timing).to_contain_text('One recorded timing: 7 s')
        expect(timing.locator('svg')).to_have_count(0)
    history = dashboard.locator('details:has(> summary:text-is("Incident history and diagnoses"))')
    history.get_by_text('Incident history and diagnoses', exact=True).click()
    diagnosis = history.get_by_role('button', name='Open selected diagnosis')
    if multi:
        chart = history.get_by_role('region', name='Incident overview grid')
        expect(page.get_by_label('Compare evaluation with')).to_have_value('published:1')
        expect(history.locator('.rank-stack:visible')).to_have_count(2)
        expect(chart.locator('tbody tr')).to_have_count(2)
        expect(chart.locator('.case-cell:visible')).to_have_count(4)
        expect(history.locator('.rank-stack [title="Not in top 5: 1"]')).to_be_visible()
        for mark in history.locator('.case-cell, .rank-stack').all():
            assert 0 < mark.bounding_box()['width'] <= 96, mark.bounding_box()
        history.get_by_role('button', name='Fixture run 1: 2 of 2 within top 3').click()
        expect(run).to_have_value('published:1')
        expect(dashboard.get_by_role('heading', name='Exact cause matches: 2 of 2 fault incidents')).to_be_visible()
        run.select_option(label='Fixture run 2')
        chart.get_by_role('button', name='Incident #2, multi-cause, Fixture run 2: rank 1').click()
        expect(diagnosis).to_have_count(0)
        chart.get_by_role('button', name='Incident #1, multi-cause, Fixture run 1: rank 2').click()
        expect(history.locator('.ref-case-name')).to_contain_text('Fixture run 1')
        expect(history.locator('.ref-case-ranks')).to_contain_text('rank 2')
        expect(chart.get_by_role('button', pressed=True)).to_have_count(1)
    else:
        expect(history.locator('.case-grid, .rank-columns, .ref-changes')).to_have_count(0)
        expect(history.locator('.ref-case-ranks')).to_contain_text('not found')
    expect(history.locator('.ref-case-name')).to_contain_text(CASE_ID)
    expect(history.locator('.ref-case-result dt').nth(1)).to_have_text('Confirmed causes')
    expect(history.locator('.ref-case-result dd').nth(1)).to_have_text('checkout, database')
    page.evaluate('document.fonts.ready')
    expect(diagnosis).to_be_visible()
    path = output / (('history' if multi else 'reviewed') + ('-mobile.png' if width == 375 else '-desktop.png'))
    history.screenshot(path=str(path))
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), path
    # Text ranges catch glyphs spilling into the next column even if the row box fits.
    problems = history.evaluate('''root => {
      const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), rects = [], issues = [];
      while (texts.nextNode()) {
        const node = texts.currentNode, el = node.parentElement;
        if (!node.textContent.trim() || el.closest('select,.sr,svg') ||
            (el.closest('details:not([open])') && !el.closest('summary'))) continue;
        const range = document.createRange(); range.selectNodeContents(node);
        for (const rect of range.getClientRects()) if (rect.width && rect.height) {
          const r = rect.toJSON();
          if (getComputedStyle(el).textOverflow === 'ellipsis') {
            r.right = Math.min(r.right, el.getBoundingClientRect().right);
          }
          if (r.left < -1 || r.right > innerWidth+1) issues.push('outside: '+node.textContent);
          for (const [s,other] of rects) if (other !== node &&
              Math.min(s.right,r.right)-Math.max(s.left,r.left)>1 &&
              Math.min(s.bottom,r.bottom)-Math.max(s.top,r.top)>2) issues.push(other.textContent+' overlaps '+node.textContent);
          rects.push([r,node]);
        }
      }
      return issues;
    }''')
    assert not problems, (path, problems)
    diagnosis.click()
    expect(page).to_have_url(url + '/app?view=diagnoses#' + (OLDER_ID if multi else CASE_ID))
    title = 'Likely services: checkout, database' if multi else 'Likely service: frontend'
    expect(page.get_by_role('heading', name=title, exact=True)).to_be_visible()
    assert not errors, errors
    print('PASS', path)
    page.close()


def main():
    output = Path(__file__).resolve().parents[1] / 'results/sparse-browser'
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory() as tmp, local_app(Path(tmp) / 'test.db') as url, sync_playwright() as p:
        browser = p.chromium.launch()
        for multi in (False, True):
            for width in (1440, 375):
                check(browser, url, output, multi, width)
        browser.close()


if __name__ == '__main__':
    main()
