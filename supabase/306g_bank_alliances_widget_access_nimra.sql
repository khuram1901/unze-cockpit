-- 306g — Bank Alliances widget toggles (Members → widgets). Applied live 18/12/2026.
-- Widgets bank_alliances.view / bank_alliances.manage are code-only (widgetRegistry.ts);
-- this just switches both on for Nimra (nimra@baranh.pk), as requested by the CEO.
-- Previously she had no widget rows (nothing to back up); her can_*_bank_alliances flags are unchanged.
insert into member_widget_overrides (member_id, widget_key, visible, updated_at)
select '8bf78c9f-5a9d-4098-bd2b-eddb69211ced', k, true, now()
from unnest(array['bank_alliances.view','bank_alliances.manage']) k
on conflict (member_id, widget_key) do update set visible = true, updated_at = now();
