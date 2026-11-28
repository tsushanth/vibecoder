import test from 'node:test';
import assert from 'node:assert/strict';
import { outcomeMeta, promptScript } from '../../lib/outcome.js';

// ---- review of PR 172, item 7: the outcomes line says which arm a build was in and what language family it was written in ----
test('promptScript names the main script of the request', () => {
    assert.equal(promptScript('Build a todo app'), 'latin');
    assert.equal(promptScript('Crea una aplicación de tareas para mi tienda'), 'latin');
    assert.equal(promptScript('मेरी दुकान के लिए एक ऐप बनाओ'), 'devanagari');
    assert.equal(promptScript('اصنع تطبيق متجر إلكتروني'), 'arabic');
    assert.equal(promptScript('帮我做一个网店应用'), 'cjk');
    assert.equal(promptScript('お店の注文アプリ'), 'cjk');
    assert.equal(promptScript('Сделай приложение для магазина'), 'cyrillic');
    assert.equal(promptScript('12345 !!!'), 'none');
    assert.equal(promptScript(undefined), 'none');
    assert.equal(promptScript('Build a tienda app 帮'), 'latin');
});

test('outcomeMeta always states locale (true or false) for a direct build, carries the project id and the prompt script, and never the prompt', () => {
    const on = outcomeMeta({ direct: true, projectId: 'p1', prompt: 'Build a shop for my store', run: { locale: true } });
    assert.deepEqual(on, { projectId: 'p1', locale: true, promptScript: 'latin' });
    const off = outcomeMeta({ direct: true, projectId: 'p2', prompt: 'اصنع تطبيق', run: { locale: false } });
    assert.deepEqual(off, { projectId: 'p2', locale: false, promptScript: 'arabic' });
    assert.equal(outcomeMeta({ direct: true, projectId: 'p3', prompt: 'x', run: undefined }).locale, false, 'a build that failed before the run result still says false');
    assert.equal('locale' in outcomeMeta({ direct: false, projectId: 'p4', prompt: 'x', run: { success: true } }), false, 'the CLI generator has no locale arm');
    assert.ok(!JSON.stringify(on).includes('Build a shop'));
});
