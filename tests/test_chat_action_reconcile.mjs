import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const chat = await readFile(new URL('../web/js/chat.js', import.meta.url), 'utf8');

test('authoritative action reconciliation never writes the whole chat history', () => {
  const merge = chat.slice(chat.indexOf('mergeAuthoritativePlans(result)'), chat.indexOf('updateSafeAction'));
  assert.match(merge, /this\._saveLocal\(\)/);
  assert.doesNotMatch(merge, /this\._save\(\)/);
  const update = chat.slice(chat.indexOf('updateActionPlan(planId'), chat.indexOf('visibleActionPlanIds'));
  assert.match(update, /this\._saveLocal\(\)/);
  assert.doesNotMatch(update, /this\._save\(\)/);
  const safeUpdate = chat.slice(chat.indexOf('updateSafeAction(actionId'), chat.indexOf('\n};', chat.indexOf('updateSafeAction(actionId')));
  assert.match(safeUpdate, /this\._saveLocal\(\)/);
  assert.doesNotMatch(safeUpdate, /this\._save\(\)/);
});

test('in-flight reconciliation serially catches up to the newest visible plan generation', () => {
  assert.match(chat, /actionStatusGeneration \+= 1/);
  assert.match(chat, /while \(true\)/);
  assert.match(chat, /generation === actionStatusGeneration/);
  assert.match(chat, /const planIds = chatStore\.visibleActionPlanIds\(\)/);
});

test('pending action confirmation is disabled while authoritative status is loading', () => {
  assert.match(chat, /actionPlansReconciling/);
  assert.match(chat, /正在核对状态…/);
});

test('temporary routine controls outrank permanent service configuration and refresh status', () => {
  const temporaryAt = chat.indexOf("intent: 'routine_control'");
  const permanentAt = chat.indexOf("intent: 'service_configure'");
  assert.ok(temporaryAt > 0 && permanentAt > temporaryAt);
  assert.match(chat, /return \{ intent: 'routine_control_clarify' \}/);
  assert.match(chat, /“今天别提醒”可能指主动日程/);
  assert.match(chat, /暂停主动日程到明早/);
  assert.match(chat, /type: 'routine_control', text/);
  assert.match(chat, /\['service_configure', 'routine_control', 'service_object_control'\]\.includes\(result\.plan\?\.action\?\.type\)/);
  assert.doesNotMatch(chat, /复盘\|提醒\)\|/);
  assert.match(chat, /\^立即恢复\$/);
  assert.match(chat, /确认后 30 分钟内可撤销/);
  assert.match(chat, /可在 \$\{undoTime\} 前撤销/);
});
