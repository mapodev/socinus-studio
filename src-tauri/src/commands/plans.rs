//! Custom reading plans (V030-PLAN F7, `user::custom_plans`). Every mutation is one undoable
//! action; progress of the plans stays with the reading plan commands in `commands::user`.

use tauri::{AppHandle, State};

use crate::commands::undo::undoable;
use crate::user::custom_plans::{self, CustomPlan, PlanSpec};
use crate::user::undo::Act;
use crate::user::{Result, UserStore};

#[tauri::command]
pub async fn custom_plans_list(app: AppHandle) -> Result<Vec<CustomPlan>> {
    crate::commands::notelinks::with_store(app, |c| custom_plans::list(c)).await
}

/// Creates a plan; with `start` it also starts on the spec's start day (one undo step).
#[tauri::command]
pub fn custom_plans_create(app: AppHandle, store: State<'_, UserStore>, name: String, spec: PlanSpec, start: bool) -> Result<CustomPlan> {
    let act = Act::new("undo.plans.create").arg("name", name.trim());
    undoable(&app, &store, "plans", act, |tx| custom_plans::create(tx, &name, &spec, start))
}

/// Edits a plan; `start_day` moves a running plan so the re-spread days start there.
#[tauri::command]
pub fn custom_plans_update(
    app: AppHandle,
    store: State<'_, UserStore>,
    id: String,
    name: String,
    spec: PlanSpec,
    start_day: Option<i64>,
) -> Result<CustomPlan> {
    let act = Act::new("undo.plans.edit").arg("name", name.trim());
    undoable(&app, &store, "plans", act, |tx| custom_plans::update(tx, &id, &name, &spec, start_day))
}

/// Deletes a plan with its progress (also one whose spec this version cannot read).
#[tauri::command]
pub fn custom_plans_delete(app: AppHandle, store: State<'_, UserStore>, id: String) -> Result<()> {
    let name = store.with(|c| custom_plans::name(c, &id))?;
    undoable(&app, &store, "plans", Act::new("undo.plans.delete").arg("name", name), |tx| custom_plans::delete(tx, &id))
}
