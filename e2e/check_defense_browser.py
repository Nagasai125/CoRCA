"""Check a prepared review workspace through the real browser and API."""
import argparse
import json
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def check_public_history(page, run, dashboard, width, screenshot):
    run.select_option(label='CIRCA · CoRCA · RE1-OB: 125 single-fault incidents')
    if width > 1000:
        scope = dashboard.get_by_text('Evaluation scope and limitations', exact=True)
        scope.click()
        expect(dashboard.get_by_text('Controlled fault test', exact=True)).to_be_visible()
        expect(dashboard.get_by_text('Production accuracy needs separate validation.', exact=False)).to_be_visible()
        source = dashboard.locator('.ref-scope-details')
        expect(source.locator('dd')).to_be_hidden()
        expect(source.locator('ul')).to_be_hidden()
        source.locator('summary').click()
        expect(source.locator('ul')).to_contain_text('Matched output size')
        expect(source.locator('dd')).to_have_text(re.compile(r'^[0-9a-f]{24}$'))
        source.locator('summary').click()
        scope.click()
    history = dashboard.locator('.case-history')
    history_toggle = dashboard.get_by_text('Incident history and diagnoses', exact=True)
    if not history.is_visible():
        history_toggle.click()
    expect(history).to_be_visible()
    expect(history).to_contain_text('Confirmed causes')
    expect(history).to_contain_text('Reported candidates')
    grid = dashboard.get_by_role('region', name='Incident overview grid')
    expect(grid).to_be_visible()
    expect(grid.locator('tbody tr')).to_have_count(8)
    expect(grid.locator('tbody tr').first.locator('td')).to_have_count(25)
    labels = grid.locator('th[scope=row]')
    assert all(label.bounding_box()['height'] <= 34 for label in labels.all())
    assert grid.bounding_box()['y'] < history.bounding_box()['y']
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    if width == 375:
        assert grid.evaluate('el => { el.scrollLeft = 400; return el.scrollLeft; }') > 0
        assert abs(labels.first.bounding_box()['x'] - grid.bounding_box()['x']) <= 1
    grid.locator('tbody tr').first.get_by_role('button').first.click()
    expect(history.locator('.ref-case-name')).to_contain_text('BARO')
    expect(history.locator('.ref-case-name strong').first).to_contain_text('Incident #1')
    dashboard.get_by_role('button', name='Next incidents').click()
    expect(grid.get_by_role('columnheader', name='#26', exact=True)).to_be_visible()
    expect(history.locator('.ref-case-name strong').first).to_contain_text('Incident #1')
    picker = dashboard.get_by_label('Inspect incident', exact=True)
    picker.select_option(index=60)
    expect(grid.get_by_role('columnheader', name='#51', exact=True)).to_be_visible()
    expect(history.locator('.ref-case-name strong').first).to_contain_text('Incident #61')
    if width == 375:
        selected = grid.get_by_role('button', pressed=True).bounding_box()
        visible = grid.bounding_box()
        label = labels.first.bounding_box()
        assert label['x'] + label['width'] <= selected['x']
        assert selected['x'] + selected['width'] <= visible['x'] + visible['width']
    page.screenshot(path=str(screenshot))
    history_toggle.click()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url',default='http://127.0.0.1:8048')
    parser.add_argument('--mode',choices=('full','demo'),required=True)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    args.output.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p:
        browser=p.chromium.launch()
        page=browser.new_page(viewport={'width':1440,'height':1000})
        errors=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        for layout,width,height in [('desktop',1440,1000),('mobile',375,950)]:
            page.set_viewport_size({'width':width,'height':height})
            page.goto(args.url+'/app?view=quality')
            run=page.get_by_label('Evaluation run',exact=True)
            primary=('BARO · CoRCA · Local concurrent-fault recordings'
                     if args.mode=='full' else 'CoRCA · synthetic workflow check')
            if args.mode=='full':
                baseline=primary.replace('CoRCA','Top-1')
                reports=page.locator('#quality-runs .quality-history-run')
                expect(reports.first).to_be_attached()
                if not run.get_by_role('option',name=baseline,exact=True).count():
                    page.locator('#quality-reports-panel > summary').click()
                older=page.get_by_role('button',name='Load earlier runs')
                while not run.get_by_role('option',name=baseline,exact=True).count() and older.is_visible():
                    count=reports.count()
                    older.click()
                    expect(reports.nth(count)).to_be_attached()
            option=run.get_by_role('option',name=primary,exact=True)
            expect(option, f'{layout}: {args.mode} mode requires {primary}').to_have_count(1)
            run.select_option(label=primary)
            headline=page.get_by_role('heading',name=re.compile(r'^Exact cause matches: \d+ of \d+ fault incidents?$'))
            expect(headline).to_be_visible()
            f1=page.locator('.ref-evaluations p').filter(has_text=re.compile(r'^Cause-set F1:'))
            expect(f1).to_be_visible()
            expect(page.locator('.ref-gate-banner')).to_have_count(0)
            comparison=page.get_by_label('Compare evaluation with',exact=True)
            comparison.select_option(value='')
            expect(f1).to_contain_text('No comparison')
            if args.mode=='full':
                peer=comparison.get_by_role('option',name=baseline,exact=True)
                expect(peer, f'{layout}: missing comparable baseline: {baseline}').to_have_count(1)
                comparison.select_option(label=baseline)
                assert comparison.input_value()!=run.input_value(), 'Baseline is the selected run'
                expect(f1).to_contain_text(re.compile(r'vs \d\.\d{3} for BARO · Top-1 \([+-]\d\.\d{3}\)'))
                print(f'{layout}: {headline.inner_text()}; {f1.inner_text()}')
            dashboard=page.locator('.ref-evaluations')
            if layout == 'desktop':
                field, peer_field = run.bounding_box(), comparison.bounding_box()
                assert abs(field['y'] - peer_field['y']) <= 1, layout
                summary = dashboard.get_by_text('Incident history and diagnoses', exact=True).bounding_box()
                assert abs(headline.bounding_box()['x'] - summary['x']) <= 1, layout
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), layout
            page.screenshot(path=str(args.output/f'evaluations-{layout}.png'),full_page=True)
            for label,detail in [('Detailed metrics and charts',dashboard.locator('.ref-duration')),
                                 ('Incident history and diagnoses',dashboard.locator('.case-history'))]:
                toggle=dashboard.get_by_text(label,exact=True)
                expect(detail).to_be_hidden()
                toggle.press('Enter')
                expect(detail).to_be_visible()
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'{layout} {label}'
                toggle.press('Enter')
            if args.mode=='full':
                check_public_history(page, run, dashboard, width, args.output/f'incident-history-{layout}.png')
            tools=page.locator('#quality-upload-form')
            expect(tools).to_be_hidden()
            page.get_by_role('button',name='Pipeline tools',exact=True).click()
            expect(tools).to_be_visible()
            commands = page.locator('#quality-pipeline-tools details')
            expect(commands.locator('code').first).to_be_hidden()
            commands.get_by_text('Pipeline commands', exact=True).click()
            expect(commands.locator('code').first).to_contain_text('scripts.defense evaluate')
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'{layout} tools'
            run.select_option(value=run.locator('option[value^="workspace:"]').first.get_attribute('value'))
            dashboard.get_by_text('Incident history and diagnoses',exact=True).click()
            identifier=dashboard.locator('.ref-case-name small').inner_text()
            link=dashboard.get_by_role('button',name='Open selected diagnosis')
            link.click()
            expect(page).to_have_url(args.url+'/app?view=diagnoses#'+identifier)
            expect(page.locator('#detail')).to_be_visible()
        page.set_viewport_size({'width':1440,'height':1000})
        jobs=page.request.get(args.url+'/v1/diagnoses?limit=200').json()
        job=next(j for j in jobs if j.get('result',{}).get('root_causes'))
        page.goto(args.url+'/app?view=diagnoses#'+job['id'])
        rows=page.locator('.ref-candidates tbody tr')
        expect(rows.first).to_be_hidden()
        page.get_by_text('Candidate scores & outcome review',exact=True).press('Enter')
        expect(rows.first).to_be_visible()
        expect(rows).to_have_count(len(job['result']['root_causes']))
        page.locator('#detail .ref-technical summary').click()
        with page.expect_download() as download:
            page.get_by_role('button',name='Download evidence',exact=True).click()
        saved=json.loads(Path(download.value.path()).read_text())
        assert saved['diagnosis']['id']==job['id'] and saved['evidence']['available']
        page.screenshot(path=str(args.output/'diagnosis-desktop.png'),full_page=True)
        assert not errors,errors
        browser.close()
    comparison_result='published baseline compared' if args.mode=='full' else 'synthetic run only; no baseline tested'
    print(f'PASS ({args.mode}): {comparison_result}; desktop/mobile evaluations and pipeline tools; diagnosis evidence download.')


if __name__=='__main__':
    main()
