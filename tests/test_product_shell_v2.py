from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]


class ProductShellV2ContractTests(unittest.TestCase):
    def test_primary_navigation_is_reduced_to_four_task_spaces(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        nav = re.search(r'<nav class="nav" id="nav".*?</nav>', html, re.S)
        self.assertIsNotNone(nav)
        items = re.findall(r'data-section="([^"]+)"', nav.group(0))
        self.assertEqual(items, ["today", "market", "focus", "research"])
        for label in ("今日", "市场", "关注", "研究"):
            self.assertIn(f">{label}</span>", nav.group(0))

    def test_whale_is_a_context_aware_global_entry(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        chat = (ROOT / "web" / "js" / "chat.js").read_text(encoding="utf-8")
        self.assertIn("鲸小财 · 全局智能中枢", html)
        self.assertIn('id="mxc-context"', html)
        self.assertIn("export const BOT_NAME = '鲸小财'", chat)
        self.assertIn("deeppulse-context", chat)
        self.assertIn("whale-view-open", chat)
        for command in ("research_new", "research_review", "services", "ai_provider", "diagnostics"):
            self.assertIn(command, chat)

    def test_whale_surfaces_one_server_owned_task_without_permanent_motion(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        app = (ROOT / "web" / "js" / "app.js").read_text(encoding="utf-8")
        css = (ROOT / "web" / "css" / "app.css").read_text(encoding="utf-8")
        self.assertIn('id="mxc-nudge"', html)
        self.assertIn('id="mxc-task"', html)
        self.assertNotIn('mxc-fab-ping', html)
        self.assertIn("cockpit?.nudge", app)
        self.assertIn("open_nudge", app)
        self.assertIn("snooze_nudge", app)
        self.assertIn('id="mxc-task-continue"', html)
        self.assertIn('id="mxc-task-stop"', html)
        self.assertIn("只有你点“继续这项任务”才会跨页面接力", html)
        self.assertIn("activate_task", app)
        self.assertIn("clear_active_task", app)
        self.assertIn("set_task_preference", app)
        self.assertIn("prefers-reduced-motion: reduce){.mxc-nudge{animation:none}", css)

    def test_today_details_are_progressively_disclosed(self):
        source = (ROOT / "web" / "js" / "pages" / "overview.js").read_text(encoding="utf-8")
        self.assertIn('<details class="today-details"', source)
        self.assertNotIn('<details class="today-details" open', source)
        self.assertIn("市场快照与详细依据", source)
        self.assertIn('<summary>查看任务构成</summary>', source)

    def test_research_starts_with_tasks_and_hides_full_builder(self):
        source = (ROOT / "web" / "js" / "pages" / "strategy.js").read_text(encoding="utf-8")
        self.assertEqual(source.count("data-research-view="), 3)
        self.assertIn('data-active-view="tasks"', source)
        self.assertIn('id="st-workflow-builder" hidden', source)

    def test_whale_can_prepare_a_zero_write_research_preview(self):
        chat = (ROOT / "web" / "js" / "chat.js").read_text(encoding="utf-8")
        strategy = (ROOT / "web" / "js" / "pages" / "strategy.js").read_text(encoding="utf-8")
        css = (ROOT / "web" / "css" / "app.css").read_text(encoding="utf-8")
        self.assertIn("case 'research_watch'", chat)
        self.assertIn("type: 'research_draft_preview'", chat)
        self.assertIn("research-intent-preview", strategy)
        self.assertIn("setResearchView('tasks');", strategy)
        self.assertIn('id="st-suggestion-layout" hidden', strategy)
        self.assertIn('.research-suggestion-layout[hidden]{display:none}', css)

    def test_whale_service_configuration_uses_authoritative_plan_and_one_primary_task(self):
        app = (ROOT / "web" / "js" / "app.js").read_text(encoding="utf-8")
        chat = (ROOT / "web" / "js" / "chat.js").read_text(encoding="utf-8")
        overview = (ROOT / "web" / "js" / "pages" / "overview.js").read_text(encoding="utf-8")
        api = (ROOT / "web" / "js" / "api.js").read_text(encoding="utf-8")
        self.assertIn("case 'service_configure'", chat)
        self.assertIn("type: 'service_configure', text", chat)
        self.assertIn("previewChatActions", overview)
        self.assertIn("mutateChatAction('confirm', servicePlanDraft.id)", overview)
        self.assertIn("mutateChatAction('undo', servicePlanDraft.id)", overview)
        self.assertIn("mutateChatAction('dismiss', servicePlanDraft.id)", overview)
        self.assertIn("status.plans?.[0]?.status === 'dismissed'", overview)
        self.assertIn("service-plan-handoff", overview)
        self.assertIn("parentPlanId", overview)
        self.assertIn("latestServiceAction", overview)
        self.assertIn("chat-action-reconcile", chat)
        self.assertIn("service-plan-handoff", chat)
        self.assertIn('取消整句安排', chat)
        self.assertIn("['executed', 'undone', 'no_change'].includes", overview)
        self.assertNotIn("api.applyServicePlan", overview)
        self.assertIn("mutateChatAction", api)
        self.assertIn("const currentWhaleTask = () =>", app)
        self.assertIn("const primary = currentWhaleTask();", app)
        self.assertNotIn("showTask(activeTask || selectedTask || activeNudge)", app)

    def test_manual_research_result_returns_to_whale_before_ai_is_called(self):
        html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
        app = (ROOT / "web" / "js" / "app.js").read_text(encoding="utf-8")
        chat = (ROOT / "web" / "js" / "chat.js").read_text(encoding="utf-8")
        api = (ROOT / "web" / "js" / "api.js").read_text(encoding="utf-8")
        strategy = (ROOT / "web" / "js" / "pages" / "strategy.js").read_text(encoding="utf-8")
        self.assertIn('id="mxc-task-result"', html)
        self.assertIn("selectedTask.taskResult", app)
        self.assertIn("setResearchChatContext(selectedTask.taskResult)", app)
        self.assertIn("选择问题不会自动发送", app)
        self.assertIn("chat-research-context", chat)
        self.assertIn("contextRef", api)
        self.assertIn("const cockpit = await api.researchCockpit()", strategy)
        self.assertIn("activeResearchTask", app)
        self.assertIn("taskContext?.contextRef", chat)

    def test_whale_followup_watch_stays_in_the_bound_result_context(self):
        chat = (ROOT / "web" / "js" / "chat.js").read_text(encoding="utf-8")
        server = (ROOT / "server.py").read_text(encoding="utf-8")
        self.assertIn("answerResultFollowupWatch", chat)
        self.assertIn("type: 'research_watch_preview'", chat)
        self.assertIn('data-watch-action-card', chat)
        self.assertIn("contextRef: action.contextRef", chat)
        self.assertIn("whale_research_followup_watch", server)
        self.assertIn("_research_watch_scope_fingerprint", server)
        self.assertIn("kind': 'watch_authorization'", server)


if __name__ == "__main__":
    unittest.main()
