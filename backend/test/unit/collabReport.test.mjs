import test from 'node:test';
import assert from 'node:assert/strict';
import { isFixRequest } from '../../lib/fixRequest.js';
import { DAY, collaboratorReport, outsideCreators } from '../../lib/collabReport.js';

test('fix requests: repairs in several languages are counted', () => {
    for (const s of ['fix it', "the button doesn't work", 'It’s broken', 'I get a blank screen', 'no funciona el botón', 'arregla el reloj', 'o jogo não funciona', 'le bouton ne marche pas',
        'Das geht nicht', 'не работает кнопка', 'исправь ошибку', '버튼이 안 돼', '오류 고쳐줘', 'ボタンが動かない', '按钮没反应', '修复一下', 'काम नहीं कर रहा', 'الزر لا يعمل', 'tombolnya tidak bisa', 'ปุ่มไม่ทำงาน']) {
        assert.equal(isFixRequest(s), true, s);
    }
});

test('fix requests: new wishes are not', () => {
    for (const s of ['add a dark mode', 'make it blue', 'add a prefix to each name', 'agrega un botón', 'добавь таймер', '배경을 파란색으로 바꿔줘', '色を青にして', '添加排行榜', 'tambahkan menu', '', null, 7]) {
        assert.equal(isFixRequest(s), false, String(s));
    }
});

test('only outside creators count', () => {
    const isOutside = outsideCreators([{ user_id: 'a', email: 'someone@gmail.com' }, { user_id: 'b', email: 'x@example.com' }, { user_id: 'c', email: 'ann.lee.12345@gmail.com' }]);
    assert.deepEqual(['a', 'b', 'c', 'tg_1', 'gone', null].map(isOutside), [true, false, false, true, false, false]);
});

test('before and after: first builds followed up, questions, answers, notes and repairs, as counts only', () => {
    const from = Date.parse('2026-11-10T00:00:00Z'); const cutover = Date.parse('2026-12-04T08:00:00Z'); const asOf = cutover + 3 * DAY;
    const iso = (t) => new Date(t).toISOString();
    const early = from + DAY; const late = cutover + 1000;
    const users = ['u1', 'u2', 'u3'].map((id) => ({ user_id: id, email: `${id}@mail.invalid` }));
    const project = (id, who, t, extra = {}) => ({ id, creator_id: who, status: 'ready', created_at: iso(t), github_repo: `app-${id}`, ...extra });
    const projects = [
        project('p0', 'u1', early - 1000, { status: 'failed' }),            // a failed build is not the first build
        project('p1', 'u1', early), project('p2', 'u1', early + 1000),       // only p1 is u1's first
        project('p3', 'u2', early), project('p4', 'u3', late),
        project('p5', 'u3', late - 5000, { forked_from: 'p1' }),             // a remix is not a build
    ];
    const usage = [{ user_id: 'u1', action_type: 'tweak', project_id: 'p1', created_at: iso(early + 60000) }];
    const deployments = [{ project_id: 'p3', subdomain: 'prev-abc', deployed_at: iso(early + 1000) }, { project_id: 'p4', subdomain: 'my-app', deployed_at: iso(late + 60000) }];
    const ev = (event, who, t, props = {}) => ({ event, user_id: who, created_at: iso(t), props });
    const events = [
        ev('build_started', 'u3', late, { build_kind: 'new' }), ev('question_shown', 'u3', late + 10), ev('question_abandoned', 'u3', late + DAY + 20),
        ev('build_started', 'u2', late, { build_kind: 'new' }), ev('answer_shown', 'u2', late + 30, { build_kind: 'new' }), ev('build_ready', 'u2', late + 60000),
        ev('notes_sent', 'u3', late + 100, { build_kind: 'new' }), ev('publish', 'u3', late + 200),
        ev('tweak_started', 'u3', late + 300), ev('tweak_submitted', 'u3', late + 300, { fix_request: true }), ev('tweak_submitted', 'u2', early, {}),
        ev('build_started', 'nobody-row', late, { build_kind: 'new' }),
    ];
    const history = [{ projectId: 'p1', creatorId: 'u1', date: iso(early + 60000), text: 'fix the timer' }, { projectId: 'p1', creatorId: 'u1', date: iso(early + 70000), text: 'add sound' }];
    const r = collaboratorReport({ users, projects, usage, deployments, events, feedback: [] }, { from, cutover, asOf, history });
    assert.deepEqual(r.before.first_build_followed_up_24h, { first_builds: 2, edited: 1, published: 0, edited_or_published: 1, edited_or_published_pct: 50 });
    assert.deepEqual(r.after.first_build_followed_up_24h, { first_builds: 1, edited: 0, published: 1, edited_or_published: 1, edited_or_published_pct: 100 });
    assert.equal(r.after.first_build_followed_up_7d.first_builds, 0, 'a week has not passed');
    assert.equal(r.before.first_build_followed_up_7d.first_builds, 2);
    assert.deepEqual([r.after.questions.new_builds, r.after.questions.asked, r.after.questions.abandoned_after_a_day], [2, 1, 1]);
    assert.deepEqual([r.after.answers_without_build.answered, r.after.answers_without_build.messages, r.after.answers_without_build.answered_new_then_built_within_a_day], [1, 3, 1]);
    assert.deepEqual([r.after.notes.notes_sent, r.after.notes.then_published_within_a_day, r.after.notes.then_either_pct], [1, 1, 100]);
    assert.deepEqual(r.after.fix_requests_recorded, { changes_requested: 1, fix_requests: 1, fix_pct: 100 });
    assert.equal(r.before.fix_requests_recorded.changes_requested, 0, 'older rows carry no yes or no');
    assert.deepEqual([r.before.fix_changes_from_history.changes_applied, r.before.fix_changes_from_history.fix_changes, r.before.fix_changes_from_history.fix_changes_per_changed_project], [2, 1, 1]);
    assert.doesNotMatch(JSON.stringify(r), /u1|p1|mail\.invalid|timer/);
});
