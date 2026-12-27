wit_bindgen::generate!({
    path: "wit",
    world: "code-mod-with-functions",
});

use std::sync::OnceLock;

use nvforever::api::{codemod, forms, inventory, log, script};

const WEAPON_FORM_ID: u32 = 0x800;
const PLAYER_REF_ID: u32 = 0x14;
static GIVE_FUNCTIONS: OnceLock<Vec<(u32, u32)>> = OnceLock::new();

struct WeaponMod;

impl Guest for WeaponMod {
    fn init() -> Result<(), String> {
        let prefix = format!("WW_{}_", codemod::self_id().replace('-', "_"));
        let items = [
            ("Give", WEAPON_FORM_ID),
            #[cfg(feature = "attachment-1")]
            ("GiveMod1", 0x820),
            #[cfg(feature = "attachment-2")]
            ("GiveMod2", 0x821),
            #[cfg(feature = "attachment-3")]
            ("GiveMod3", 0x822),
        ];
        let mut functions = Vec::with_capacity(items.len());
        for (suffix, form_id) in items {
            let command = format!("{prefix}{suffix}");
            let function_id = script::register(&command, &[], script::ParamType::Int)
                .map_err(|error| error.message)?;
            functions.push((function_id, form_id));
            log::write(log::Level::Info, &format!("Spawn console command: {command}"));
        }
        GIVE_FUNCTIONS.set(functions).map_err(|_| "Spawn commands already registered".to_owned())
    }

    fn call_function(id: u32, _args: Vec<Value>, _ctx: script::CallCtx) -> Result<Value, String> {
        let form_id = GIVE_FUNCTIONS.get().and_then(|functions| {
            functions.iter().find_map(|&(function_id, form_id)| (function_id == id).then_some(form_id))
        }).ok_or_else(|| "Unknown function ID".to_owned())?;
        let plugin = format!("{}.esp", codemod::self_id());
        let item = forms::resolve(&plugin, form_id)
            .map_err(|error| error.message)?;
        inventory::add(PLAYER_REF_ID, item, 1, false).map_err(|error| error.message)?;
        Ok(Value::Int(1))
    }

    fn on_config_changed(_key: String) {}
    fn on_visual_tick(_dt: f32) {}
    fn on_shutdown() {}
}

export!(WeaponMod);
