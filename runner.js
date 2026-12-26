'use strict';

const { chromium } = require('playwright');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const TARGET_URL = process.env.TARGET_URL || 'https://example.com';
const INSTRUCTION = (process.env.INSTRUCTION || '').trim();
const TASK = (process.env.TASK || 'summarise').trim().toLowerCase();
const SEND_IMAGE = String(process.env.SEND_IMAGE || '').toLowerCase() === 'true';
const SESSION_NAME = (process.env.SESSION_NAME || '').trim();
const SESSION_STATE = (process.env.SESSION_STATE || '').trim();
const WATCH = String(process.env.WATCH || '').toLowerCase() === 'true';
const INTERVAL = Math.max(30, parseInt(process.env.INTERVAL || '300', 10) || 300);
const MAX_CHECKS = Math.max(1, parseInt(process.env.MAX_CHECKS || '6', 10) || 6);
const DRY_RUN_REQUESTED = String(process.env.DRY_RUN || '').toLowerCase() === 'true';
// A run may only talk to a real user chat. A dispatch that marks itself a test,
// or a chat id that is not a plausible numeric Telegram chat id, is forced to dry
// run, so a stray test dispatch can never reach a person.
const TEST_MODE = ['TEST_MODE', 'TEST', 'INPUT_TEST']
  .some((k) => String(process.env[k] || '').toLowerCase() === 'true');
const CHAT_IS_REAL = /^-?\d{6,}$/.test(String(CHAT_ID || '').trim());
// no job id means the run cannot be attributed to a real request, so it stays dry
const JOB_ID_MISSING = !String(process.env.JOB_ID || '').trim();
const DRY_RUN = DRY_RUN_REQUESTED || TEST_MODE || !CHAT_IS_REAL || JOB_ID_MISSING;
const DRY_RUN_REASON = DRY_RUN_REQUESTED
  ? 'dry_run requested'
  : (TEST_MODE
    ? 'test flag on the dispatch'
    : (!CHAT_IS_REAL
      ? 'chat id "' + CHAT_ID + '" is not a real user chat'
      : 'no job_id on the dispatch, so this run is not a live request'));
// what actually reached Telegram this run, reported to the worker at the end
const DELIVERY = { delivered: false, sent_kind: null, message_id: 0 };
function noteDelivery(kind, result) {
  // a dry run reports nothing sent: delivered false and sent_kind null
  if (DRY_RUN) {
    DELIVERY.delivered = false;
    DELIVERY.sent_kind = null;
    DELIVERY.message_id = 0;
    return;
  }
  DELIVERY.sent_kind = kind;
  DELIVERY.message_id = (result && result.message_id) || 0;
  DELIVERY.delivered = DELIVERY.message_id > 0;
}
const BROWSER_CHANNEL = (process.env.BROWSER_CHANNEL || '').trim();
const FORCE_LIVE = String(process.env.FORCE_LIVE || '').toLowerCase() === 'true';
// the worker sets this only inside its Telegram update handler, so a reply to a
// request the user just made can be sent at any hour
const ALLOW_LIVE = ['ALLOW_LIVE', 'ALLOWLIVE', 'INPUT_ALLOWLIVE']
  .some((k) => String(process.env[k] || '').toLowerCase() === 'true');
const QUIET_TZ = (process.env.RUNNER_TZ || 'Europe/Istanbul').trim();
const QUIET_FROM = 23;
const QUIET_TO = 9;
const CRED_SITE = (process.env.CRED_SITE || '').trim();
const CRED_USER_SECRET = process.env.CRED_USER_SECRET || '';
const CRED_PASS_SECRET = process.env.CRED_PASS_SECRET || '';

// dispatch inputs that must not appear in a step env block are read from the event payload
function eventInput(name) {
  try {
    const p = process.env.GITHUB_EVENT_PATH;
    if (!p) return '';
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return (j && j.inputs && j.inputs[name]) || '';
  } catch (e) {
    return '';
  }
}

const CRED_FETCH_URL = (eventInput('cred_fetch_url') || process.env.CRED_FETCH_URL || '').trim();
const CRED_RUN_TOKEN = eventInput('cred_run_token') || process.env.CRED_RUN_TOKEN || '';

// credentials for this run: filled by the fetch endpoint, else the repo secrets
let loginUser = CRED_USER_SECRET;
let loginPass = CRED_PASS_SECRET;
const REPO = process.env.GITHUB_REPOSITORY || '';
const RUNNER_FETCH_KEY = process.env.RUNNER_FETCH_KEY || '';
const AGNES_BASE = 'https://apihub.agnes-ai.com';
const AGNES_KEY = process.env.AGNES_API_KEY || '';
const AGNES_MODEL = 'agnes-video-2.5-flash';
const JOB_ID = (process.env.JOB_ID || '').trim();
const JOB_DONE_URL = 'https://cm7-bashabot.kkvkkkkkkk100.workers.dev/jobdone';
const KIT_URL = (process.env.KIT_URL || '').trim() || 'https://cm7-bashabot.kkvkkkkkkk100.workers.dev/v/kit-game3d';
const PAGES_BASE = (process.env.PAGES_BASE || '').trim() || 'https://ntaqnaq-cpu.github.io/cm7-agent/games/';

/* ------------------------------------------------------------------ */
/* godot: a real project built from a JSON config, exported for the web */
/* ------------------------------------------------------------------ */

const GODOT_TPL_BASE = (process.env.GODOT_TPL_BASE || '').trim() || 'https://raw.githubusercontent.com/ntaqnaq-cpu/cm7-agent/main/tools/godot/';
const GODOT_PAGES_BASE = (process.env.GODOT_PAGES_BASE || '').trim() || 'https://ntaqnaq-cpu.github.io/cm7-agent/godot/';

const GODOT_PROJECT_GO = `config_version=5

[application]

config/name="__GAME_TITLE__"
run/main_scene="res://main.tscn"
config/features=PackedStringArray("4.3", "GL Compatibility")

[display]

window/size/viewport_width=1152
window/size/viewport_height=648
window/stretch/mode="canvas_items"
window/stretch/aspect="expand"

[rendering]

renderer/rendering_method="gl_compatibility"
renderer/rendering_method.mobile="gl_compatibility"
anti_aliasing/quality/msaa_3d=0
`;
const GODOT_MAIN_TSCN = `[gd_scene load_steps=2 format=3 uid="uid://cm7godotmain01"]

[ext_resource type="Script" path="res://game.gd" id="1_game"]

[node name="Main" type="Node3D"]
script = ExtResource("1_game")
`;
const GODOT_EXPORT_PRESETS = `[preset.0]

name="Web"
platform="Web"
runnable=true
advanced_options=false
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter="*.json, *.ttf"
exclude_filter=""
export_path="build/index.html"
encryption_include_filters=""
encryption_exclude_filters=""
encrypt_pck=false
encrypt_directory=false
script_export_mode=2

[preset.0.options]

custom_template/debug=""
custom_template/release=""
variant/extensions_support=false
variant/thread_support=false
vram_texture_compression/for_desktop=true
vram_texture_compression/for_mobile=false
html/export_icon=true
html/custom_html_shell=""
html/head_include=""
html/canvas_resize_policy=2
html/focus_canvas_on_start=true
html/experimental_virtual_keyboard=false
progressive_web_app/enabled=false
`;
const GODOT_GAME_GD = `extends Node3D

# Config-driven 3D racer / runner. Everything is built at runtime from config.json.

const DEFAULTS := {
	"id": "game",
	"title": "Street Racer",
	"subtitle": "",
	"mode": "race",
	"player": "car",
	"world": "city",
	"rivals": 4,
	"laps": 3,
	"level_goal_m": 600,
	"speed": 1.0,
	"car_color": "#ff3355",
	"accent": "#5ad1ff",
	"time_of_day": "day"
}

var cfg := {}
var rng := RandomNumberGenerator.new()

var waypoints: Array[Vector3] = []
var track_a := 92.0
var track_b := 62.0

var player: CharacterBody3D
var car_root: Node3D
var wheels: Array[Node3D] = []
var cam: Camera3D
var cam_mode := 0

var speed := 0.0
var max_speed := 34.0
var is_runner := false

var started := false
var finished := false
var race_time := 0.0
var lap := 0
var laps_total := 3
var total_angle := 0.0
var last_angle := 0.0
var distance_run := 0.0
var last_pos := Vector3.ZERO
var goal_m := 600.0

var rivals: Array[Dictionary] = []

var ui: CanvasLayer
var ui_root: Control
var lbl_lap: Label
var lbl_speed: Label
var lbl_time: Label
var lbl_pos: Label
var lbl_msg: Label
var overlay: Control
var touch := {"left": false, "right": false, "accel": false, "brake": false}

var _mat_cache := {}

func _ready() -> void:
	load_config()
	rng.seed = 20261227
	build_world()
	build_player()
	build_rivals()
	build_hud()
	print("GAME_READY mode=", cfg_str("mode", "race"), " player=", cfg_str("player", "car"), " world=", cfg_str("world", "city"), " rivals=", rivals.size())
	if OS.get_environment("GAME_SELFTEST") == "1":
		_selftest = true
		start_game()

# ---------- config ----------

func _cfg(key: String, fallback):
	if cfg.has(key) and cfg[key] != null:
		return cfg[key]
	return fallback

func cfg_str(key: String, fallback: String) -> String:
	return str(_cfg(key, fallback))

func cfg_int(key: String, fallback: int) -> int:
	var v = _cfg(key, fallback)
	if typeof(v) == TYPE_FLOAT or typeof(v) == TYPE_INT:
		return int(v)
	return fallback

func cfg_float(key: String, fallback: float) -> float:
	var v = _cfg(key, fallback)
	if typeof(v) == TYPE_FLOAT or typeof(v) == TYPE_INT:
		return float(v)
	return fallback

func load_config() -> void:
	var txt := ""
	if FileAccess.file_exists("res://config.json"):
		txt = FileAccess.get_file_as_string("res://config.json")
	var parsed = null
	if txt.strip_edges() != "":
		parsed = JSON.parse_string(txt)
	if typeof(parsed) == TYPE_DICTIONARY:
		cfg = parsed
		print("CONFIG_OK keys=", cfg.size())
	else:
		cfg = DEFAULTS.duplicate(true)
		print("CONFIG_FALLBACK")
	laps_total = max(1, cfg_int("laps", 3))
	goal_m = max(50.0, cfg_float("level_goal_m", 600.0))
	max_speed = 34.0 * clamp(cfg_float("speed", 1.0), 0.4, 2.0)
	is_runner = cfg_str("player", "car") == "runner" or cfg_str("mode", "race") == "runner"
	if is_runner:
		max_speed = 9.5 * clamp(cfg_float("speed", 1.0), 0.5, 2.0)

# ---------- helpers ----------

func mat(color: Color, rough := 0.75, metal := 0.0) -> StandardMaterial3D:
	var key := color.to_html(false) + "_" + str(rough) + "_" + str(metal)
	if _mat_cache.has(key):
		return _mat_cache[key]
	var m := StandardMaterial3D.new()
	m.albedo_color = color
	m.roughness = rough
	m.metallic = metal
	_mat_cache[key] = m
	return m

func add_box(parent: Node, pos: Vector3, size: Vector3, color: Color, yaw := 0.0) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = size
	mi.mesh = bm
	mi.material_override = mat(color)
	mi.position = pos
	mi.rotation.y = yaw
	parent.add_child(mi)
	return mi

func add_solid_box(parent: Node, pos: Vector3, size: Vector3, color: Color, yaw := 0.0) -> StaticBody3D:
	var body := StaticBody3D.new()
	body.position = pos
	body.rotation.y = yaw
	var cs := CollisionShape3D.new()
	var shape := BoxShape3D.new()
	shape.size = size
	cs.shape = shape
	body.add_child(cs)
	var mi := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = size
	mi.mesh = bm
	mi.material_override = mat(color)
	body.add_child(mi)
	parent.add_child(body)
	return body

# ---------- world ----------

func build_world() -> void:
	var night := cfg_str("time_of_day", "day") == "night"
	var env := Environment.new()
	env.background_mode = Environment.BG_COLOR
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	if night:
		env.background_color = Color(0.02, 0.03, 0.08)
		env.ambient_light_color = Color(0.28, 0.32, 0.5)
		env.ambient_light_energy = 1.1
	else:
		env.background_color = Color(0.52, 0.72, 0.95)
		env.ambient_light_color = Color(0.85, 0.88, 0.95)
		env.ambient_light_energy = 1.0
	var we := WorldEnvironment.new()
	we.environment = env
	add_child(we)

	var sun := DirectionalLight3D.new()
	sun.rotation_degrees = Vector3(-52, -38, 0)
	sun.light_energy = 0.5 if night else 1.15
	sun.light_color = Color(0.7, 0.78, 1.0) if night else Color(1.0, 0.97, 0.9)
	sun.shadow_enabled = false
	add_child(sun)

	var ground := StaticBody3D.new()
	var gcs := CollisionShape3D.new()
	gcs.shape = WorldBoundaryShape3D.new()
	ground.add_child(gcs)
	add_child(ground)

	var plane := MeshInstance3D.new()
	var pm := PlaneMesh.new()
	pm.size = Vector2(2600, 2600)
	plane.mesh = pm
	var ground_color := Color(0.17, 0.19, 0.18)
	if cfg_str("world", "city") == "terrain":
		ground_color = Color(0.24, 0.34, 0.2)
	plane.material_override = mat(ground_color, 0.95)
	add_child(plane)

	build_track()
	if cfg_str("world", "city") == "terrain":
		build_terrain()
	else:
		build_city()

func _dist_to_track(p: Vector3) -> float:
	var best := 1e9
	var n := waypoints.size()
	for i in range(n):
		var a: Vector3 = waypoints[i]
		var b: Vector3 = waypoints[(i + 1) % n]
		var ab := Vector3(b.x - a.x, 0.0, b.z - a.z)
		var ap := Vector3(p.x - a.x, 0.0, p.z - a.z)
		var denom := ab.length_squared()
		var t := 0.0
		if denom > 0.0001:
			t = clamp(ap.dot(ab) / denom, 0.0, 1.0)
		var proj := Vector3(a.x + ab.x * t, 0.0, a.z + ab.z * t)
		var d := Vector2(p.x - proj.x, p.z - proj.z).length()
		if d < best:
			best = d
	return best

func build_track() -> void:
	var n := 48
	waypoints.clear()
	for i in range(n):
		var t := TAU * float(i) / float(n)
		var cx := cos(t)
		var cz := sin(t)
		var x: float = signf(cx) * pow(absf(cx), 0.62) * track_a
		var z: float = signf(cz) * pow(absf(cz), 0.62) * track_b
		waypoints.append(Vector3(x, 0.0, z))
	var road := Node3D.new()
	road.name = "Track"
	add_child(road)
	var road_mat := mat(Color(0.12, 0.12, 0.14), 0.92)
	var line_mat := mat(Color(0.92, 0.92, 0.88), 0.6)
	var curb_mat := mat(Color(0.85, 0.2, 0.2), 0.7)
	for i in range(n):
		var a: Vector3 = waypoints[i]
		var b: Vector3 = waypoints[(i + 1) % n]
		var mid := (a + b) * 0.5
		var d := Vector3(b.x - a.x, 0.0, b.z - a.z)
		var length := d.length()
		var yaw := atan2(d.x, d.z)
		var seg := MeshInstance3D.new()
		var bm := BoxMesh.new()
		bm.size = Vector3(9.5, 0.2, length + 0.8)
		seg.mesh = bm
		seg.material_override = road_mat
		seg.position = Vector3(mid.x, 0.1, mid.z)
		seg.rotation.y = yaw
		road.add_child(seg)
		if i % 2 == 0:
			var dash := MeshInstance3D.new()
			var dm := BoxMesh.new()
			dm.size = Vector3(0.35, 0.06, maxf(1.0, length * 0.45))
			dash.mesh = dm
			dash.material_override = line_mat
			dash.position = Vector3(mid.x, 0.22, mid.z)
			dash.rotation.y = yaw
			road.add_child(dash)
		if i % 4 == 0:
			var curb := MeshInstance3D.new()
			var cm := BoxMesh.new()
			cm.size = Vector3(0.6, 0.35, length + 0.8)
			curb.mesh = cm
			curb.material_override = curb_mat
			var side := Vector3(d.z, 0.0, -d.x).normalized()
			curb.position = Vector3(mid.x + side.x * 5.0, 0.18, mid.z + side.z * 5.0)
			curb.rotation.y = yaw
			road.add_child(curb)

func build_city() -> void:
	var node := Node3D.new()
	node.name = "City"
	add_child(node)
	var colors := [Color(0.56, 0.57, 0.62), Color(0.42, 0.45, 0.52), Color(0.64, 0.6, 0.54), Color(0.34, 0.36, 0.42), Color(0.5, 0.53, 0.6)]
	var step := 27.0
	var count := 0
	var x := -216.0
	while x <= 216.0:
		var z := -216.0
		while z <= 216.0:
			var p := Vector3(x, 0.0, z)
			if _dist_to_track(p) > 18.0 and Vector2(x, z).length() < 225.0:
				var h := rng.randf_range(9.0, 42.0)
				if rng.randf() < 0.15:
					h = rng.randf_range(52.0, 88.0)
				var w := rng.randf_range(10.0, 16.0)
				var dd := rng.randf_range(10.0, 16.0)
				var col: Color = colors[count % colors.size()]
				add_solid_box(node, Vector3(x, h * 0.5, z), Vector3(w, h, dd), col)
				if h > 40.0:
					add_box(node, Vector3(x, h + 1.5, z), Vector3(w * 0.4, 3.0, dd * 0.4), Color(0.7, 0.2, 0.2))
				count += 1
			z += step
		x += step
	print("CITY_BUILDINGS ", count)

func build_terrain() -> void:
	var node := Node3D.new()
	node.name = "Terrain"
	add_child(node)
	var trunk_mat := mat(Color(0.28, 0.2, 0.12), 0.9)
	var leaf_mat := mat(Color(0.16, 0.42, 0.18), 0.85)
	var rock_mat := mat(Color(0.4, 0.4, 0.42), 0.9)
	var trees := 0
	var i := 0
	while i < 260:
		var x := rng.randf_range(-240.0, 240.0)
		var z := rng.randf_range(-240.0, 240.0)
		var p := Vector3(x, 0.0, z)
		if _dist_to_track(p) > 14.0:
			var h := rng.randf_range(6.0, 13.0)
			var trunk := MeshInstance3D.new()
			var tm := CylinderMesh.new()
			tm.top_radius = 0.35
			tm.bottom_radius = 0.5
			tm.height = h
			trunk.mesh = tm
			trunk.material_override = trunk_mat
			trunk.position = Vector3(x, h * 0.5, z)
			node.add_child(trunk)
			var crown := MeshInstance3D.new()
			var cm := SphereMesh.new()
			cm.radius = rng.randf_range(2.0, 3.6)
			cm.height = cm.radius * 2.0
			crown.mesh = cm
			crown.material_override = leaf_mat
			crown.position = Vector3(x, h + cm.radius * 0.6, z)
			node.add_child(crown)
			trees += 1
		i += 1
	var m := 0
	while m < 26:
		var ang := TAU * float(m) / 26.0
		var rad := rng.randf_range(210.0, 300.0)
		var mh := rng.randf_range(30.0, 90.0)
		var mountain := MeshInstance3D.new()
		var mm := CylinderMesh.new()
		mm.top_radius = 0.0
		mm.bottom_radius = rng.randf_range(50.0, 95.0)
		mm.height = mh
		mm.radial_segments = 10
		mountain.mesh = mm
		mountain.material_override = rock_mat
		mountain.position = Vector3(cos(ang) * rad, mh * 0.5, sin(ang) * rad)
		node.add_child(mountain)
		m += 1
	print("TERRAIN_TREES ", trees)

# ---------- player ----------

func build_player() -> void:
	player = CharacterBody3D.new()
	player.name = "Player"
	var cs := CollisionShape3D.new()
	if is_runner:
		var cap := CapsuleShape3D.new()
		cap.radius = 0.45
		cap.height = 1.7
		cs.shape = cap
		cs.position = Vector3(0, 0.9, 0)
	else:
		var box := BoxShape3D.new()
		box.size = Vector3(2.0, 1.1, 4.2)
		cs.shape = box
		cs.position = Vector3(0, 0.7, 0)
	player.add_child(cs)
	add_child(player)

	var start: Vector3 = waypoints[0]
	var nextp: Vector3 = waypoints[1]
	var dir := Vector3(nextp.x - start.x, 0.0, nextp.z - start.z).normalized()
	player.position = Vector3(start.x, 0.1, start.z)
	player.rotation.y = atan2(-dir.x, -dir.z)
	last_pos = player.position
	last_angle = atan2(player.position.z, player.position.x)
	total_angle = 0.0

	car_root = Node3D.new()
	car_root.name = "Body"
	player.add_child(car_root)
	var main_col := Color.from_string(cfg_str("car_color", "#ff3355"), Color(0.9, 0.2, 0.25))
	var accent_col := Color.from_string(cfg_str("accent", "#5ad1ff"), Color(0.35, 0.8, 1.0))
	if is_runner:
		add_box(car_root, Vector3(0, 1.0, 0), Vector3(0.7, 1.0, 0.45), main_col)
		add_box(car_root, Vector3(0, 1.62, 0), Vector3(0.36, 0.36, 0.36), Color(0.9, 0.75, 0.6))
		add_box(car_root, Vector3(0.3, 0.55, 0), Vector3(0.24, 0.9, 0.24), Color(0.15, 0.15, 0.2))
		add_box(car_root, Vector3(-0.3, 0.55, 0), Vector3(0.24, 0.9, 0.24), Color(0.15, 0.15, 0.2))
	else:
		add_box(car_root, Vector3(0, 0.75, 0), Vector3(1.9, 0.62, 4.1), main_col)
		add_box(car_root, Vector3(0, 1.22, -0.15), Vector3(1.55, 0.55, 2.0), main_col.darkened(0.12))
		add_box(car_root, Vector3(0, 1.25, -0.2), Vector3(1.45, 0.42, 0.35), Color(0.1, 0.12, 0.16))
		add_box(car_root, Vector3(0, 0.95, -2.05), Vector3(1.7, 0.18, 0.16), accent_col)
		add_box(car_root, Vector3(0, 0.95, 2.05), Vector3(1.7, 0.18, 0.16), Color(0.9, 0.15, 0.15))
		add_box(car_root, Vector3(0, 0.55, -2.0), Vector3(1.9, 0.2, 0.3), Color(0.12, 0.12, 0.14))
		add_box(car_root, Vector3(0, 0.55, 2.0), Vector3(1.9, 0.2, 0.3), Color(0.12, 0.12, 0.14))
		add_box(car_root, Vector3(0, 1.55, 0.9), Vector3(0.18, 0.5, 0.18), Color(0.12, 0.12, 0.14))
		var wheel_col := Color(0.09, 0.09, 0.1)
		var offs := [Vector3(1.0, 0.6, -1.35), Vector3(-1.0, 0.6, -1.35), Vector3(1.0, 0.6, 1.35), Vector3(-1.0, 0.6, 1.35)]
		for o in offs:
			var w := Node3D.new()
			var wm := MeshInstance3D.new()
			var cyl := CylinderMesh.new()
			cyl.top_radius = 0.42
			cyl.bottom_radius = 0.42
			cyl.height = 0.32
			cyl.radial_segments = 12
			wm.mesh = cyl
			wm.material_override = mat(wheel_col, 0.9)
			wm.rotation_degrees = Vector3(0, 0, 90)
			w.add_child(wm)
			w.position = o
			car_root.add_child(w)
			wheels.append(w)

	if cfg_str("time_of_day", "day") == "night":
		var lamp := OmniLight3D.new()
		lamp.light_energy = 3.0
		lamp.omni_range = 26.0
		lamp.position = Vector3(0, 1.6, -2.2)
		car_root.add_child(lamp)

	cam = Camera3D.new()
	cam.name = "Camera"
	cam.fov = 72.0
	cam.far = 900.0
	add_child(cam)
	var behind := Vector3(sin(player.rotation.y), 0.0, cos(player.rotation.y))
	cam.position = player.position + behind * 10.0 + Vector3(0, 4.6, 0)
	cam.look_at(player.position + Vector3(0, 1.2, 0), Vector3.UP)
	cam.current = true

# ---------- rivals ----------

func build_rivals() -> void:
	var count := 0 if is_runner else int(clamp(cfg_int("rivals", 4), 0, 12))
	if count <= 0:
		return
	var node := Node3D.new()
	node.name = "Rivals"
	add_child(node)
	var palette := [Color(0.2, 0.45, 0.95), Color(0.95, 0.75, 0.15), Color(0.25, 0.8, 0.45), Color(0.85, 0.3, 0.85), Color(0.95, 0.5, 0.2), Color(0.3, 0.85, 0.9)]
	for i in range(count):
		var r := Node3D.new()
		var col: Color = palette[i % palette.size()]
		add_box(r, Vector3(0, 0.75, 0), Vector3(1.85, 0.6, 4.0), col)
		add_box(r, Vector3(0, 1.2, -0.1), Vector3(1.5, 0.5, 1.9), col.darkened(0.15))
		add_box(r, Vector3(0, 0.9, -2.0), Vector3(1.6, 0.16, 0.14), Color(0.95, 0.95, 0.8))
		node.add_child(r)
		var wp: int = int((waypoints.size() * (i + 1)) / (count + 1))
		var p: Vector3 = waypoints[wp]
		r.position = Vector3(p.x, 0.05, p.z)
		var base_speed := max_speed * rng.randf_range(0.72, 0.93)
		rivals.append({"node": r, "next": (wp + 1) % waypoints.size(), "speed": base_speed})

# ---------- hud ----------

func build_theme() -> Theme:
	var t := Theme.new()
	if ResourceLoader.exists("res://fonts/Cairo-Regular.ttf"):
		var f = load("res://fonts/Cairo-Regular.ttf")
		if f != null:
			t.default_font = f
	t.default_font_size = 22
	return t

func make_label(text: String, size_px: int, color: Color) -> Label:
	var l := Label.new()
	l.text = text
	l.add_theme_font_size_override("font_size", size_px)
	l.add_theme_color_override("font_color", color)
	l.add_theme_color_override("font_outline_color", Color(0, 0, 0, 0.85))
	l.add_theme_constant_override("outline_size", 6)
	return l

func build_hud() -> void:
	ui = CanvasLayer.new()
	ui.name = "HUD"
	add_child(ui)
	ui_root = Control.new()
	ui_root.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	ui_root.mouse_filter = Control.MOUSE_FILTER_IGNORE
	ui_root.theme = build_theme()
	ui.add_child(ui_root)

	lbl_speed = make_label("0 km/h", 34, Color(1, 1, 1))
	lbl_speed.position = Vector2(24, 18)
	ui_root.add_child(lbl_speed)

	lbl_lap = make_label("", 26, Color(0.42, 0.85, 1.0))
	lbl_lap.position = Vector2(24, 62)
	ui_root.add_child(lbl_lap)

	lbl_pos = make_label("", 26, Color(1, 0.92, 0.45))
	lbl_pos.position = Vector2(24, 98)
	ui_root.add_child(lbl_pos)

	lbl_time = make_label("00:00.0", 26, Color(1, 1, 1))
	lbl_time.position = Vector2(24, 134)
	ui_root.add_child(lbl_time)

	lbl_msg = make_label("", 30, Color(1, 0.95, 0.6))
	lbl_msg.set_anchors_and_offsets_preset(Control.PRESET_CENTER_TOP)
	lbl_msg.position = Vector2(-150, 200)
	lbl_msg.size = Vector2(300, 40)
	lbl_msg.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	ui_root.add_child(lbl_msg)

	build_touch_buttons()
	build_overlay()
	update_hud_labels()

func build_touch_buttons() -> void:
	var accent := Color.from_string(cfg_str("accent", "#5ad1ff"), Color(0.35, 0.8, 1.0))
	var specs := [
		{"key": "left", "text": "<", "pos": Vector2(28, -150), "anchor": 0},
		{"key": "right", "text": ">", "pos": Vector2(140, -150), "anchor": 0},
		{"key": "brake", "text": "|", "pos": Vector2(-250, -150), "anchor": 1},
		{"key": "accel", "text": "^", "pos": Vector2(-138, -150), "anchor": 1}
	]
	for spec in specs:
		var b := Button.new()
		b.text = str(spec["text"])
		b.add_theme_font_size_override("font_size", 40)
		var sb := StyleBoxFlat.new()
		sb.bg_color = Color(0.05, 0.06, 0.09, 0.55)
		sb.border_color = accent
		sb.set_border_width_all(2)
		sb.set_corner_radius_all(16)
		b.add_theme_stylebox_override("normal", sb)
		var sb2 := StyleBoxFlat.new()
		sb2.bg_color = Color(0.05, 0.06, 0.09, 0.9)
		sb2.border_color = accent
		sb2.set_border_width_all(3)
		sb2.set_corner_radius_all(16)
		b.add_theme_stylebox_override("pressed", sb2)
		b.focus_mode = Control.FOCUS_NONE
		if int(spec["anchor"]) == 0:
			b.set_anchors_and_offsets_preset(Control.PRESET_BOTTOM_LEFT)
		else:
			b.set_anchors_and_offsets_preset(Control.PRESET_BOTTOM_RIGHT)
		b.position = spec["pos"]
		b.size = Vector2(96, 96)
		var key := str(spec["key"])
		b.button_down.connect(func(): touch[key] = true)
		b.button_up.connect(func(): touch[key] = false)
		ui_root.add_child(b)

func build_overlay() -> void:
	overlay = Control.new()
	overlay.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	overlay.mouse_filter = Control.MOUSE_FILTER_STOP
	ui_root.add_child(overlay)
	var bg := ColorRect.new()
	bg.color = Color(0.03, 0.04, 0.07, 0.94)
	bg.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	overlay.add_child(bg)
	var accent := Color.from_string(cfg_str("accent", "#5ad1ff"), Color(0.35, 0.8, 1.0))
	var title := make_label(cfg_str("title", "Street Racer"), 60, accent)
	title.set_anchors_and_offsets_preset(Control.PRESET_CENTER_TOP)
	title.position = Vector2(-420, 140)
	title.size = Vector2(840, 90)
	title.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	overlay.add_child(title)
	var sub := make_label(cfg_str("subtitle", ""), 26, Color(0.85, 0.88, 0.95))
	sub.set_anchors_and_offsets_preset(Control.PRESET_CENTER_TOP)
	sub.position = Vector2(-420, 235)
	sub.size = Vector2(840, 40)
	sub.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	overlay.add_child(sub)
	var hint := make_label("WASD / arrows  ·  C camera", 20, Color(0.7, 0.75, 0.85))
	hint.set_anchors_and_offsets_preset(Control.PRESET_CENTER_TOP)
	hint.position = Vector2(-420, 292)
	hint.size = Vector2(840, 30)
	hint.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	overlay.add_child(hint)
	var start_btn := Button.new()
	start_btn.text = "ابدأ"
	start_btn.add_theme_font_size_override("font_size", 34)
	start_btn.set_anchors_and_offsets_preset(Control.PRESET_CENTER_TOP)
	start_btn.position = Vector2(-130, 370)
	start_btn.size = Vector2(260, 84)
	var sb := StyleBoxFlat.new()
	sb.bg_color = Color(0.06, 0.08, 0.12, 0.95)
	sb.border_color = accent
	sb.set_border_width_all(3)
	sb.set_corner_radius_all(18)
	start_btn.add_theme_stylebox_override("normal", sb)
	start_btn.add_theme_stylebox_override("hover", sb)
	start_btn.add_theme_stylebox_override("pressed", sb)
	start_btn.pressed.connect(start_game)
	overlay.add_child(start_btn)

func start_game() -> void:
	if started:
		return
	started = true
	race_time = 0.0
	lap = 0
	total_angle = 0.0
	last_angle = atan2(player.position.z, player.position.x)
	distance_run = 0.0
	last_pos = player.position
	overlay.visible = false
	lbl_msg.text = ""

func update_hud_labels() -> void:
	if lbl_lap == null:
		return
	if is_runner:
		lbl_lap.text = "المسافة %d / %d م" % [int(distance_run), int(goal_m)]
		lbl_pos.text = ""
	else:
		lbl_lap.text = "اللفة %d / %d" % [mini(lap + 1, laps_total), laps_total]
		lbl_pos.text = "المركز %d / %d" % [player_rank(), rivals.size() + 1]
	lbl_speed.text = "%d km/h" % int(absf(speed) * 3.6)
	var mins := int(race_time / 60.0)
	var secs := race_time - float(mins) * 60.0
	lbl_time.text = "%02d:%04.1f" % [mins, secs]

# ---------- loop ----------

var _c_toggle_held := false
var _selftest := false
var _selftest_t := 0.0

func _process(delta: float) -> void:
	if not started:
		return
	if not finished:
		race_time += delta
		update_camera(delta)
		update_progress(delta)
	update_hud_labels()
	if Input.is_key_pressed(KEY_C):
		if not _c_toggle_held:
			_c_toggle_held = true
			cam_mode = 1 - cam_mode
	else:
		_c_toggle_held = false
	if _selftest:
		_selftest_tick(delta)
	if finished and Input.is_key_pressed(KEY_R):
		get_tree().reload_current_scene()

func _physics_process(delta: float) -> void:
	if player == null:
		return
	if not started or finished:
		velocity_decel(delta)
		return
	var accel_in := 0.0
	var brake_in := 0.0
	var steer_in := 0.0
	if Input.is_key_pressed(KEY_W) or Input.is_key_pressed(KEY_UP) or touch["accel"]:
		accel_in = 1.0
	if Input.is_key_pressed(KEY_S) or Input.is_key_pressed(KEY_DOWN) or touch["brake"]:
		brake_in = 1.0
	if Input.is_key_pressed(KEY_A) or Input.is_key_pressed(KEY_LEFT) or touch["left"]:
		steer_in -= 1.0
	if Input.is_key_pressed(KEY_D) or Input.is_key_pressed(KEY_RIGHT) or touch["right"]:
		steer_in += 1.0

	if _selftest:
		accel_in = 1.0
		steer_in = 0.35
	var accel_rate := 15.0 if not is_runner else 9.0
	var brake_rate := 30.0 if not is_runner else 14.0
	if is_runner and brake_in < 1.0:
		accel_in = 1.0
	if accel_in > 0.0:
		speed = minf(speed + accel_rate * delta, max_speed)
	elif brake_in > 0.0:
		speed = maxf(speed - brake_rate * delta, -max_speed * 0.35)
	else:
		speed = move_toward(speed, 0.0, (5.0 if not is_runner else 3.0) * delta)

	var ratio := clampf(absf(speed) / max_speed, 0.0, 1.0)
	var turn := lerpf(2.7, 1.15, ratio)
	if is_runner:
		turn = lerpf(3.6, 2.2, ratio)
	if absf(speed) > 0.6:
		player.rotation.y -= steer_in * turn * delta * signf(speed)
		if not is_runner and car_root != null:
			car_root.rotation.z = lerpf(car_root.rotation.z, -steer_in * 0.06 * ratio, 0.15)

	var fwd := Vector3(-sin(player.rotation.y), 0.0, -cos(player.rotation.y))
	player.velocity.x = fwd.x * speed
	player.velocity.z = fwd.z * speed
	if not player.is_on_floor():
		player.velocity.y -= 26.0 * delta
	else:
		player.velocity.y = 0.0
	player.move_and_slide()

	if not is_runner:
		for w in wheels:
			w.rotation.x -= speed * delta * 2.2

func _selftest_tick(delta: float) -> void:
	_selftest_t += delta
	if int(_selftest_t * 2.0) != int((_selftest_t - delta) * 2.0):
		print("SELFTEST t=", snappedf(_selftest_t, 0.5), " pos=", player.position, " speed=", snappedf(speed, 0.1), " lap=", lap, " rank=", player_rank())
	if _selftest_t > 12.0:
		print("SELFTEST_DONE dist=", snappedf(player.position.distance_to(waypoints[0]), 0.1), " lap=", lap)
		get_tree().quit()

func velocity_decel(delta: float) -> void:
	speed = move_toward(speed, 0.0, 18.0 * delta)
	player.velocity.x = 0.0
	player.velocity.z = 0.0
	if not player.is_on_floor():
		player.velocity.y -= 26.0 * delta
	else:
		player.velocity.y = 0.0
	player.move_and_slide()

func update_camera(delta: float) -> void:
	if cam == null or player == null:
		return
	var p := player.position
	var behind := Vector3(sin(player.rotation.y), 0.0, cos(player.rotation.y))
	var want: Vector3
	if cam_mode == 0:
		want = p + behind * 10.5 + Vector3(0, 4.8, 0)
	else:
		want = p - behind * 0.4 + Vector3(0, 2.1, 0)
	var k := 1.0 - pow(0.0015, delta)
	cam.position = cam.position.lerp(want, k)
	if cam_mode == 1:
		cam.look_at(p - behind * 26.0 + Vector3(0, 1.4, 0), Vector3.UP)
	else:
		cam.look_at(p + Vector3(0, 1.3, 0), Vector3.UP)

func update_progress(delta: float) -> void:
	var p := player.position
	if is_runner:
		var d := Vector2(p.x - last_pos.x, p.z - last_pos.z).length()
		if d < 30.0:
			distance_run += d
		last_pos = p
		if distance_run >= goal_m:
			finish_run()
		return
	var ang := atan2(p.z, p.x)
	var d_ang := wrapf(ang - last_angle, -PI, PI)
	total_angle += d_ang
	last_angle = ang
	if absf(total_angle) >= TAU:
		total_angle -= TAU * signf(total_angle)
		lap += 1
		if lap >= laps_total:
			finish_run()
	for r in rivals:
		var node: Node3D = r["node"]
		var tgt: Vector3 = waypoints[int(r["next"])]
		var to := Vector3(tgt.x - node.position.x, 0.0, tgt.z - node.position.z)
		if to.length() < 8.0:
			r["next"] = (int(r["next"]) + 1) % waypoints.size()
		if to.length() > 0.01:
			var dir := to.normalized()
			node.position += dir * float(r["speed"]) * delta
			node.rotation.y = atan2(-dir.x, -dir.z)

func player_rank() -> int:
	if is_runner:
		return 1
	var p := player.position
	var mine := absf(atan2(p.z, p.x))
	var rank := 1
	for r in rivals:
		var node: Node3D = r["node"]
		var a := absf(atan2(node.position.z, node.position.x))
		if a > mine:
			rank += 1
	return rank

func finish_run() -> void:
	if finished:
		return
	finished = true
	speed = 0.0
	var mins := int(race_time / 60.0)
	var secs := race_time - float(mins) * 60.0
	if is_runner:
		lbl_msg.text = "خلصت %d م في %02d:%04.1f" % [int(goal_m), mins, secs]
	else:
		lbl_msg.text = "خلصت %d لفات في %02d:%04.1f" % [laps_total, mins, secs]
	print("GAME_FINISH time=", race_time, " laps=", lap)
`;

function godotConfig(args) {
  const a = args && typeof args === 'object' ? args : {};
  const inner = (a.config && typeof a.config === 'object') ? a.config : {};
  const merged = Object.assign({}, inner, a);
  delete merged.config;
  const str = (k, d) => (merged[k] === undefined || merged[k] === null || String(merged[k]).trim() === '' ? d : String(merged[k]));
  const num = (k, d, lo, hi) => {
    const v = parseFloat(merged[k]);
    if (!isFinite(v)) return d;
    return Math.min(hi, Math.max(lo, v));
  };
  return {
    id: str('id', 'godot-game').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'godot-game',
    title: str('title', 'Street Racer'),
    subtitle: str('subtitle', ''),
    mode: (str('mode', 'race') === 'runner' ? 'runner' : 'race'),
    player: (str('player', 'car') === 'runner' ? 'runner' : 'car'),
    world: (str('world', 'city') === 'terrain' ? 'terrain' : 'city'),
    rivals: Math.round(num('rivals', 4, 0, 12)),
    laps: Math.round(num('laps', 3, 1, 20)),
    level_goal_m: Math.round(num('level_goal_m', 600, 50, 20000)),
    speed: num('speed', 1, 0.4, 2),
    car_color: str('car_color', '#ff3355'),
    accent: str('accent', '#5ad1ff'),
    time_of_day: (str('time_of_day', 'day') === 'night' ? 'night' : 'day'),
  };
}

async function taskGodotBuild(args) {
  const t0 = Date.now();
  const cfg = godotConfig(args);
  const id = cfg.id;
  const repo = process.env.GITHUB_WORKSPACE || process.cwd();
  const projDir = path.join('/tmp', 'godot-' + id);
  const outDir = path.join(projDir, 'build');
  const relDir = path.join('docs', 'godot', id);
  const pubDir = path.join(repo, relDir);
  const git = (a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const steps = [];
  const step = (label, fn) => {
    const s = Date.now();
    const out = fn();
    steps.push(label + ' ' + ((Date.now() - s) / 1000).toFixed(1) + 's');
    return out;
  };

  const publishError = (msg) => {
    try {
      fs.mkdirSync(pubDir, { recursive: true });
      fs.writeFileSync(path.join(pubDir, 'BUILD_ERROR.txt'), msg + '\n\n' + steps.join('\n'));
      git(['config', 'user.email', 'runner@users.noreply.github.com']);
      git(['config', 'user.name', 'cm7 runner']);
      git(['add', relDir]);
      git(['commit', '-m', 'godot build error ' + id]);
      git(['push', 'origin', 'HEAD:main']);
      log('godot_build: error published at ' + GODOT_PAGES_BASE + id + '/BUILD_ERROR.txt');
    } catch (e) {
      log('godot_build: could not publish the error file: ' + (e && e.message ? e.message : e));
    }
  };

  try {
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(projDir, 'fonts'), { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, 'project.godot'), GODOT_PROJECT_GO.split('__GAME_TITLE__').join(cfg.title));
    fs.writeFileSync(path.join(projDir, 'main.tscn'), GODOT_MAIN_TSCN);
    fs.writeFileSync(path.join(projDir, 'export_presets.cfg'), GODOT_EXPORT_PRESETS);
    fs.writeFileSync(path.join(projDir, 'game.gd'), GODOT_GAME_GD);
    fs.writeFileSync(path.join(projDir, 'config.json'), JSON.stringify(cfg, null, 2) + '\n');
    // Arabic + Latin text needs a font with those glyphs; the default Godot font has neither Arabic nor a full Latin set
    try {
      const fres = await fetch(GODOT_TPL_BASE + 'Cairo-Regular.ttf');
      if (fres.ok) {
        fs.writeFileSync(path.join(projDir, 'fonts', 'Cairo-Regular.ttf'), Buffer.from(await fres.arrayBuffer()));
        steps.push('font ok');
      } else {
        steps.push('font missing HTTP ' + fres.status);
      }
    } catch (e) {
      steps.push('font fetch failed');
    }

    const ver = step('version', () => runCmd('godot', ['--version'], 60000).trim());
    step('import', () => {
      try {
        return runCmd('godot', ['--headless', '--path', projDir, '--import'], 420000);
      } catch (e) {
        steps.push('import exit ' + (e && e.status ? e.status : '?'));
        return '';
      }
    });
    let expOut = '';
    step('export', () => {
      try {
        expOut = runCmd('godot', ['--headless', '--path', projDir, '--export-release', 'Web', path.join(outDir, 'index.html')], 600000);
      } catch (e) {
        expOut = String((e && e.stdout) || '') + String((e && e.stderr) || '') + ' exit ' + (e && e.status ? e.status : '?');
        steps.push('export exit ' + (e && e.status ? e.status : '?'));
      }
      return expOut;
    });
    const files = fs.existsSync(outDir) ? fs.readdirSync(outDir) : [];
    const idx = path.join(outDir, 'index.html');
    if (!fs.existsSync(idx)) {
      const msg = 'no index.html after export. godot ' + ver + '\nexport output:\n' + String(expOut).slice(-1500) + '\nfiles: ' + files.join(', ');
      publishError(msg);
      return { body: '❌ فشل تصدير لعبة Godot\n' + msg.slice(0, 900), title: '' };
    }
    if (!files.some((f) => f.endsWith('.wasm'))) {
      const msg = 'export produced no wasm. files: ' + files.join(', ');
      publishError(msg);
      return { body: '❌ التصدير ناقص (لا يوجد ملف wasm)\n' + msg, title: '' };
    }
    const wasmBytes = files.filter((f) => f.endsWith('.wasm')).reduce((n, f) => n + fs.statSync(path.join(outDir, f)).size, 0);

    fs.rmSync(pubDir, { recursive: true, force: true });
    fs.mkdirSync(pubDir, { recursive: true });
    for (const f of files) {
      fs.copyFileSync(path.join(outDir, f), path.join(pubDir, f));
    }
    const zipName = id + '-project.zip';
    step('zip', () => execFileSync('zip', ['-q', '-r', path.join(pubDir, zipName), '.', '-x', 'build/*', '-x', '.godot/*'], { cwd: projDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }));

    git(['config', 'user.email', 'runner@users.noreply.github.com']);
    git(['config', 'user.name', 'cm7 runner']);
    git(['add', relDir]);
    let sha = '';
    try {
      git(['commit', '-m', 'godot build ' + id]);
      git(['push', 'origin', 'HEAD:main']);
      sha = git(['rev-parse', 'HEAD']).slice(0, 7);
    } catch (e) {
      const msg = String((e && e.stderr) || (e && e.message) || e);
      if (msg.includes('nothing to commit')) {
        sha = git(['rev-parse', 'HEAD']).slice(0, 7);
        steps.push('unchanged');
      } else {
        throw e;
      }
    }
    const url = GODOT_PAGES_BASE + id + '/index.html';
    const zipUrl = GODOT_PAGES_BASE + id + '/' + zipName;
    const total = ((Date.now() - t0) / 1000).toFixed(0);
    log('godot_build: ' + id + ' -> ' + url + ' commit ' + sha + ' wasm ' + Math.round(wasmBytes / 1024) + 'KB total ' + total + 's ' + steps.join(' | '));
    const body = '🎮 ' + cfg.title + '\n' + url + '\n' +
      'مشروع Godot كامل: ' + zipUrl + '\n' +
      cfg.world + ' · ' + cfg.mode + ' · ' + cfg.rivals + ' منافسين · ' + cfg.laps + ' لفات\n' +
      'Godot ' + ver + ' · بناء ' + total + ' ثانية · ' + sha;
    return { body: body, title: '', document: path.join(pubDir, zipName) };
  } catch (e) {
    const msg = String((e && e.stdout ? e.stdout : '') + (e && e.stderr ? e.stderr : '') + (e && e.message ? e.message : e)).slice(-1500);
    publishError(msg);
    return { body: '❌ فشل بناء Godot\n' + msg.slice(0, 900), title: '' };
  }
}


// values that must never appear in any log line or message
const RUNTIME_SECRETS = [CRED_USER_SECRET, CRED_PASS_SECRET, CRED_RUN_TOKEN, RUNNER_FETCH_KEY, AGNES_KEY].filter((v) => v && v.length >= 3);

function addRuntimeSecret(v) {
  if (v && v.length >= 3 && !RUNTIME_SECRETS.includes(v)) RUNTIME_SECRETS.push(v);
}
const SHOT = 'screenshot.png';
const DOWNLOAD_DIR = 'downloads';
const MAX_MESSAGE = 3900;
const MAX_TEXT = 2500;

const TASK_NAMES = [
  'summarise', 'extract_links', 'extract_table', 'extract_text', 'screenshot',
  'check_price', 'search_in_site', 'fill_form', 'click_sequence', 'wait_and_read', 'download_file', 'login', 'clip', 'image', 'imageweb', 'tts', 'doc_read', 'convert', 'compress', 'upscale', 'bgremove', 'buildgame', 'godot_build',
];

let TASK_ARGS = {};
try {
  const raw = (process.env.TASK_ARGS || '').trim();
  if (raw) TASK_ARGS = JSON.parse(raw);
} catch (e) {
  console.log('task_args is not valid JSON, ignoring: ' + e.message);
  TASK_ARGS = {};
}

if (!TOKEN || !CHAT_ID) {
  console.error('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID secret.');
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* secret masking: nothing that looks like a key ever leaves the runner */
/* ------------------------------------------------------------------ */

const SECRET_PATTERNS = [
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b[A-Fa-f0-9]{40,}\b/g,
  /\b[A-Za-z0-9+/]{44,}={0,2}\b/g,
];

function maskValue(v) {
  if (!v || v.length < 10) return '****';
  return v.slice(0, 4) + '…' + v.slice(-4);
}

function maskSecrets(text) {
  if (!text) return { text: '', count: 0 };
  let out = String(text);
  let count = 0;
  for (const lit of RUNTIME_SECRETS) {
    if (!lit) continue;
    const parts = out.split(lit);
    if (parts.length > 1) {
      count += parts.length - 1;
      out = parts.join(maskValue(lit) + ' (محجوب)');
    }
  }
  // key: value / key=value pairs keep the label and mask only the value
  out = out.replace(/((?:api[_-]?key|apikey|token|secret|password|passwd|authorization|bearer|private[_-]?key|access[_-]?key|client[_-]?secret|مفتاح|كلمة المرور)\s*[:=]\s*["']?)([^\s"',;()]{8,})/gi, (m, label, value) => {
    if (value.includes('…') || value.includes('محجوب')) return m;
    count += 1;
    return label + maskValue(value) + ' (محجوب)';
  });
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m) => {
      if (m.includes('…') || m.includes('محجوب')) return m;
      count += 1;
      return maskValue(m) + ' (محجوب)';
    });
  }
  return { text: out, count };
}

function log(msg) {
  console.log(maskSecrets(String(msg)).text);
}

/* ------------------------------------------------------------------ */
/* telegram                                                            */
/* ------------------------------------------------------------------ */

const api = (method) => `https://api.telegram.org/bot${TOKEN}/${method}`;

async function tgPost(method, form) {
  if (DRY_RUN) {
    console.log('[dry-run] ' + method + ': ' + JSON.stringify(form.get ? Object.fromEntries([...form.entries()].filter(([k]) => k !== 'photo' && k !== 'document')) : {}));
    return { ok: true, result: { message_id: 0, chat: { id: CHAT_ID } } };
  }
  const res = await fetch(api(method), { method: 'POST', body: form });
  return res.json();
}

async function getChat() {
  if (DRY_RUN) { console.log('[dry-run] skipping getChat'); return { ok: true }; }
  const res = await fetch(`${api('getChat')}?chat_id=${encodeURIComponent(CHAT_ID)}`);
  const data = await res.json();
  console.log('getChat ok=' + data.ok);
  if (data.ok) {
    const c = data.result || {};
    console.log('chat type=' + c.type + ' name=' + [c.first_name, c.last_name].filter(Boolean).join(' ') + ' username=' + (c.username || '-'));
  } else {
    console.log('getChat error: ' + JSON.stringify(data));
  }
  return data;
}

async function sendMessage(text) {
  const { text: safe, count } = maskSecrets(text);
  let body = safe.length > MAX_MESSAGE ? safe.slice(0, MAX_MESSAGE - 3) + '...' : safe;
  if (count) body += '\n\n🔒 تم حجب ' + count + ' قيمة تبدو مفتاحًا أو توكنًا ولم تُرسل.';
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  form.append('text', body);
  form.append('disable_web_page_preview', 'true');
  const data = await tgPost('sendMessage', form);
  if (!data.ok) {
    console.log('sendMessage error: ' + JSON.stringify(data));
    throw new Error('Telegram sendMessage failed');
  }
  console.log('sendMessage ok message_id=' + data.result.message_id);
  noteDelivery('text', data.result);
  return data.result;
}

async function sendPhotoFile(filePath, caption) {
  const { text, count } = maskSecrets(caption || '');
  let body = text.length > 1000 ? text.slice(0, 997) + '...' : text;
  if (count) body += '\n🔒 تم حجب ' + count + ' قيمة.';
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  if (body) form.append('caption', body);
  const buf = fs.readFileSync(filePath);
  const mime = /\.png$/i.test(filePath) ? 'image/png' : 'image/jpeg';
  form.append('photo', new Blob([buf], { type: mime }), path.basename(filePath));
  const data = await tgPost('sendPhoto', form);
  if (!data.ok) {
    console.log('sendPhoto error: ' + JSON.stringify(data));
    throw new Error('Telegram sendPhoto failed');
  }
  console.log('sendPhoto ok message_id=' + data.result.message_id);
  noteDelivery('photo', data.result);
  return data.result;
}

async function sendPhoto(caption) {
  return sendPhotoFile(SHOT, caption);
}

async function sendDocument(filePath, caption) {
  const { text, count } = maskSecrets(caption);
  let body = text.length > 1000 ? text.slice(0, 997) + '...' : text;
  if (count) body += '\n🔒 تم حجب ' + count + ' قيمة.';
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  form.append('caption', body);
  const buf = fs.readFileSync(filePath);
  form.append('document', new Blob([buf], { type: 'application/octet-stream' }), path.basename(filePath));
  const data = await tgPost('sendDocument', form);
  if (!data.ok) {
    console.log('sendDocument error: ' + JSON.stringify(data));
    throw new Error('Telegram sendDocument failed');
  }
  console.log('sendDocument ok message_id=' + data.result.message_id);
  noteDelivery('document', data.result);
  return data.result;
}

async function sendVideo(filePath, caption) {
  const { text, count } = maskSecrets(caption || '');
  let body = text.length > 1000 ? text.slice(0, 997) + '...' : text;
  if (count) body += '\n🔒 تم حجب ' + count + ' قيمة.';
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  if (body) form.append('caption', body);
  form.append('supports_streaming', 'true');
  const buf = fs.readFileSync(filePath);
  form.append('video', new Blob([buf], { type: 'video/mp4' }), path.basename(filePath));
  const data = await tgPost('sendVideo', form);
  if (!data.ok) {
    console.log('sendVideo error: ' + JSON.stringify(data));
    throw new Error('Telegram sendVideo failed');
  }
  console.log('sendVideo ok message_id=' + data.result.message_id);
  noteDelivery('video', data.result);
  return data.result;
}

async function sendMediaGroup(files, captions) {
  const caps = Array.isArray(captions) ? captions : [captions || ''];
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  const media = files.map((f, i) => {
    const { text, count } = maskSecrets(caps[i] || '');
    let cap = text.length > 900 ? text.slice(0, 897) + '...' : text;
    if (count) cap += '\n🔒 تم حجب ' + count + ' قيمة.';
    return { type: 'photo', media: 'attach://file' + i, ...(cap ? { caption: cap } : {}) };
  });
  form.append('media', JSON.stringify(media));
  files.forEach((f, i) => {
    form.append('file' + i, new Blob([fs.readFileSync(f)], { type: 'image/png' }), path.basename(f));
  });
  const data = await tgPost('sendMediaGroup', form);
  if (!data.ok) {
    console.log('sendMediaGroup error: ' + JSON.stringify(data));
    throw new Error('Telegram sendMediaGroup failed');
  }
  noteDelivery('photo', Array.isArray(data.result) ? data.result[0] : data.result);
  console.log('sendMediaGroup ok count=' + files.length);
  return data.result;
}

/* ------------------------------------------------------------------ */
/* page helpers                                                        */
/* ------------------------------------------------------------------ */

function looksLikeLoginWall(url, text, hasPasswordField) {
  if (/\/(login|signin|sign-in|auth|session|sso)(\/|\?|$)/i.test(url)) return true;
  if (/accounts\.google\.com|login\.microsoftonline|okta\.com|auth0\.com/i.test(url)) return true;
  if (!hasPasswordField) return false;
  const t = (text || '').slice(0, 4000);
  const phrases = [/sign in to continue/i, /please (sign|log) in/i, /log in to continue/i, /تسجيل الدخول/, /سجّل الدخول/, /الجلسة (انتهت|منتهية)/];
  if (phrases.some((re) => re.test(t))) return true;
  return (text || '').trim().length < 1500;
}

async function pageText(page) {
  return page.evaluate(() => (document.body ? document.body.innerText : ''));
}

async function elementText(page, selector) {
  if (!selector) return pageText(page);
  const loc = page.locator(selector).first();
  if ((await loc.count()) === 0) return '';
  return loc.innerText().catch(() => '');
}

function clip(text, n) {
  const t = String(text || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > n ? t.slice(0, n - 3) + '...' : t;
}

function stamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}


/* ------------------------------------------------------------------ */
/* login helpers                                                       */
/* ------------------------------------------------------------------ */

const LOGIN_URL_RE = /\/(login|signin|sign-in|auth|session|sso)(\/|\?|$)/i;

const IDENT_SELECTORS = [
  'input[name="username"]', 'input[name="email"]', 'input[name="login"]', 'input[name="identifier"]',
  'input[name="phone"]', 'input[type="email"]', 'input[autocomplete="username"]',
  'input[id*="username" i]', 'input[id*="email" i]', 'input[id*="login" i]', 'input[type="text"]',
];
const PASS_SELECTORS = ['input[name="password"]', 'input[type="password"]', 'input[id*="password" i]'];
const SUBMIT_SELECTORS = [
  'button[type="submit"]', 'input[type="submit"]', 'form button[type="submit"]',
  'button:has-text("Log in")', 'button:has-text("Log In")', 'button:has-text("Sign in")',
  'button:has-text("تسجيل الدخول")', 'button:has-text("دخول")',
];

async function firstVisible(page, selectors) {
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel).first();
      if ((await loc.count()) > 0 && (await loc.isVisible())) return { loc, sel };
    } catch (e) { /* try the next selector */ }
  }
  return null;
}

// some login pages show a QR / social panel first and reveal the email form on a click
async function revealLoginFields(page) {
  const candidates = [
    'a[href*="phone-or-email"]',
    '[data-e2e*="email"]',
    'a:has-text("Use phone")', 'button:has-text("Use phone")',
    'a:has-text("Use email")', 'button:has-text("Use email")',
    'a:has-text("phone / email")', 'button:has-text("phone / email")',
    'a:has-text("Log in with email")', 'button:has-text("Log in with email")',
    'a:has-text("بريد")', 'button:has-text("بريد")',
    'a:has-text("هاتف")', 'button:has-text("هاتف")',
  ];
  const el = await firstVisible(page, candidates);
  if (!el) return false;
  log('login: revealing the email/phone form via ' + el.sel);
  await el.loc.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(2500);
  return true;
}

async function loginSnapshot(page) {
  const url = page.url();
  const text = await pageText(page);
  const hasPassword = await page.evaluate(() => Array.from(document.querySelectorAll('input[type="password"]')).some((e) => {
    const r = e.getBoundingClientRect();
    const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
  }));
  const challenge = await page.evaluate(() => {
    const sel = [
      'iframe[src*="captcha"]', 'iframe[src*="hcaptcha"]', 'iframe[src*="recaptcha"]', 'iframe[src*="turnstile"]',
      '[class*="captcha"]', '[id*="captcha"]', '[class*="Captcha"]', '[class*="slider"]', '[class*="verify-slider"]',
      '[class*="secsdk-captcha"]', '[id*="captcha_container"]',
    ];
    return sel.some((q) => document.querySelector(q));
  });
  return { url, text, hasPassword, challenge };
}

function classifyLogin(snap, beforeUrl) {
  const t = (snap.text || '').toLowerCase();
  if (snap.challenge || /verify you are human|are you a robot|slide to verify|drag the slider|enter the characters|unusual traffic|تحقق من أنك|لست روبوت|اسحب|كابتشا/.test(t)) return 'captcha';
  if (/one-time code|verification code|verify your identity|two-factor|2-step verification|enter the 6-digit|رمز التحقق|رمز التأكيد|التحقق بخطوتين|أدخل الرمز/.test(t)) return '2fa';
  const errorWords = /incorrect|invalid|wrong|doesn'?t match|didn'?t match|too many (attempts|tries)|unable to sign in|not valid|كلمة المرور غير|بيانات غير صحيحة|اسم المستخدم غير|خطأ في (كلمة|بيانات)|غير صحيحة|غير صحيح/.test(t);
  if (errorWords && (snap.hasPassword || LOGIN_URL_RE.test(snap.url))) return 'badcreds';
  if (errorWords) return 'badcreds';
  const leftLogin = snap.url !== beforeUrl && !LOGIN_URL_RE.test(snap.url);
  if (!snap.hasPassword && (leftLogin || /log ?out|sign out|my account|profile|تسجيل الخروج|حسابي/.test(t))) return 'success';
  return 'unknown';
}

function hostOf(u) {
  try {
    const withScheme = String(u).includes('://') ? String(u) : 'https://' + String(u);
    return new URL(withScheme).hostname.toLowerCase().replace(/^www\./, '');
  } catch (e) {
    return '';
  }
}

function hostsMatch(a, b) {
  if (!a || !b) return false;
  return a === b || a.endsWith('.' + b) || b.endsWith('.' + a);
}

async function fetchCredentials() {
  if (!CRED_FETCH_URL) return { ok: false, status: 0 };
  try {
    const res = await fetch(CRED_FETCH_URL, {
      method: 'POST',
      headers: { 'X-Run-Token': CRED_RUN_TOKEN, 'X-Runner-Key': RUNNER_FETCH_KEY },
    });
    if (res.status === 200) {
      const j = await res.json().catch(() => null);
      if (!j || !j.username || !j.password) {
        log('cred fetch: 200 without usable credentials');
        return { ok: false, status: 200 };
      }
      const siteHost = hostOf(j.site);
      const targetHost = hostOf(TARGET_URL);
      if (!hostsMatch(siteHost, targetHost)) {
        log('cred fetch: site mismatch, stored for "' + (j.site || '(none)') + '" but the run opens "' + TARGET_URL + '"');
        return { ok: false, status: -1, site: j.site || '', target: targetHost };
      }
      loginUser = String(j.username);
      loginPass = String(j.password);
      addRuntimeSecret(loginUser);
      addRuntimeSecret(loginPass);
      log('cred fetch ok (site=' + (j.site || '-') + '), values withheld');
      return { ok: true, status: 200 };
    }
    log('cred fetch failed: HTTP ' + res.status);
    return { ok: false, status: res.status };
  } catch (e) {
    log('cred fetch failed: ' + (e && e.message ? e.message : e));
    return { ok: false, status: 0 };
  }
}

async function taskLogin(page) {
  const site = CRED_SITE || '<SITE>';
  if (!loginUser || !loginPass) {
    return {
      body: '⚠️ لا توجد بيانات دخول لـ ' + site + '.\nتعذّر جلب بيانات الدخول لهذا التشغيل، ولا توجد أسرار CRED_' + site + '_USER و CRED_' + site + '_PASS في المستودع الخاص.',
      title: await page.title(),
    };
  }
  console.log('login: credentials present user=yes pass=yes site=' + site + ' source=' + (CRED_FETCH_URL ? 'fetch-endpoint' : 'repo-secret'));

  let ident = await firstVisible(page, IDENT_SELECTORS);
  if (!ident) {
    const revealed = await revealLoginFields(page);
    if (revealed) ident = await firstVisible(page, IDENT_SELECTORS);
  }
  if (!ident) return { body: '(لم أجد حقل اسم المستخدم أو البريد في الصفحة)', title: await page.title() };
  const pass = await firstVisible(page, PASS_SELECTORS);
  if (!pass) return { body: '(لم أجد حقل كلمة المرور في الصفحة)', title: await page.title() };

  await ident.loc.fill(loginUser);
  await pass.loc.fill(loginPass);
  const beforeUrl = page.url();
  const submit = await firstVisible(page, SUBMIT_SELECTORS);
  if (submit) await submit.loc.click(); else await pass.loc.press('Enter');
  try { await page.waitForLoadState('networkidle', { timeout: 20000 }); } catch (e) { /* keep going */ }
  await page.waitForTimeout(3000);

  let snap = await loginSnapshot(page);
  let verdict = classifyLogin(snap, beforeUrl);
  console.log('login: first attempt verdict=' + verdict);

  if (verdict === 'unknown') {
    const pass2 = await firstVisible(page, PASS_SELECTORS);
    if (pass2) {
      await pass2.loc.fill(loginPass);
      const submit2 = await firstVisible(page, SUBMIT_SELECTORS);
      if (submit2) await submit2.loc.click(); else await pass2.loc.press('Enter');
      try { await page.waitForLoadState('networkidle', { timeout: 20000 }); } catch (e) { /* keep going */ }
      await page.waitForTimeout(3000);
      snap = await loginSnapshot(page);
      verdict = classifyLogin(snap, beforeUrl);
      console.log('login: retry verdict=' + verdict);
    }
  }

  const tail = '\nالرابط: ' + snap.url;
  if (verdict === 'success') return { body: '✅ تم الدخول' + tail, title: await page.title() };
  if (verdict === 'captcha') return { body: '🔒 كابتشا\nالموقع يطلب تحققًا بشريًا، ولن أحاول حله.' + tail, title: await page.title() };
  if (verdict === '2fa') return { body: '🔒 رمز تحقق مطلوب\nالموقع يطلب رمزًا أو تحققًا بخطوتين، أوقفت المحاولة.' + tail, title: await page.title() };
  if (verdict === 'badcreds') return { body: '❌ بيانات غلط\nرفض الموقع بيانات الدخول، ولم أحاول أكثر من مرة.' + tail, title: await page.title() };
  const visible = clip(snap.text, 600);
  return { body: '❌ نتيجة غير معروفة\n' + visible + tail, title: await page.title() };
}




/* ------------------------------------------------------------------ */
/* media helpers: download, run, tts, docs, convert, zip, upscale      */
/* ------------------------------------------------------------------ */

async function downloadUrl(url, filename) {
  const res = await fetch(url, { headers: { 'User-Agent': 'cm7-agent/1.0' } });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  const out = path.join(DOWNLOAD_DIR, filename);
  fs.writeFileSync(out, buf);
  return { path: out, size: buf.length, type: String(res.headers.get('content-type') || '') };
}

function runCmd(cmd, args, timeoutMs) {
  return execFileSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs || 180000, maxBuffer: 32 * 1024 * 1024 });
}

async function sendVoiceFile(filePath, caption) {
  const { text, count } = maskSecrets(caption || '');
  let body = text.length > 900 ? text.slice(0, 897) + '...' : text;
  if (count) body += '\n🔒 تم حجب ' + count + ' قيمة.';
  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  if (body) form.append('caption', body);
  const buf = fs.readFileSync(filePath);
  form.append('voice', new Blob([buf], { type: 'audio/mpeg' }), path.basename(filePath));
  let data = await tgPost('sendVoice', form);
  if (!data.ok) {
    log('sendVoice failed, trying sendAudio');
    const f2 = new FormData();
    f2.append('chat_id', CHAT_ID);
    if (body) f2.append('caption', body);
    f2.append('audio', new Blob([buf], { type: 'audio/mpeg' }), path.basename(filePath));
    data = await tgPost('sendAudio', f2);
  }
  if (!data.ok) throw new Error('Telegram voice send failed');
  console.log('sendVoice ok message_id=' + data.result.message_id);
  noteDelivery('voice', data.result);
  return data.result;
}

async function taskTts(args) {
  const text = String(args.text || INSTRUCTION || '').trim();
  if (!text) return { body: '(مهمة tts تحتاج {"text":"..."} أو تعليمات)', title: '' };
  const voice = String(args.voice || 'ar-EG-SalmaNeural');
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  const out = path.join(DOWNLOAD_DIR, 'tts-' + Date.now() + '.mp3');
  const t0 = Date.now();
  runCmd('edge-tts', ['--voice', voice, '--text', text, '--write-media', out], 180000);
  const size = fs.statSync(out).size;
  log('tts: ' + voice + ' ' + size + ' bytes in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
  return { body: text.slice(0, 200), voice: out, title: '' };
}

function docExtract(filePath) {
  const script = path.join(__dirname, 'tools', 'doc_extract.py');
  return runCmd('python3', [script, filePath]);
}

async function taskDocRead(args) {
  const url = String(args.url || args.path || TARGET_URL || '').trim();
  if (!url) return { body: '(مهمة doc_read تحتاج {"url":"..."})', title: '' };
  const name = decodeURIComponent(url.split('?')[0].split('/').pop() || 'doc.bin').replace(/[^\w.\-]+/g, '_');
  const f = await downloadUrl(url, 'doc-' + Date.now() + '-' + name);
  let text = '';
  try {
    text = docExtract(f.path);
  } catch (e) {
    log('doc_read: extraction failed: ' + (e && e.message ? e.message : e));
    return { body: '❌ تعذّر استخراج النص من ' + name, title: '' };
  }
  const cap = parseInt(args.max_chars || 3500, 10) || 3500;
  const clipped = text.length > cap ? text.slice(0, cap) + '\n... (' + text.length + ' حرفًا إجمالًا)' : text;
  log('doc_read: ' + name + ' -> ' + text.length + ' chars, ' + f.size + ' bytes');
  return { body: '📄 ' + name + '\n\n' + clipped, title: '' };
}

async function taskConvert(args) {
  const url = String(args.url || TARGET_URL || '').trim();
  const to = String(args.to || '').replace(/^\./, '').toLowerCase();
  if (!url || !to) return { body: '(مهمة convert تحتاج {"url":"...","to":"png|jpg|mp3|mp4|wav|ogg"})', title: '' };
  const name = decodeURIComponent(url.split('?')[0].split('/').pop() || 'in.bin');
  const f = await downloadUrl(url, 'conv-' + Date.now() + '-' + name.replace(/[^\w.\-]+/g, '_'));
  const out = path.join(DOWNLOAD_DIR, 'converted-' + Date.now() + '.' + to);
  const t0 = Date.now();
  try {
    runCmd('ffmpeg', ['-y', '-i', f.path, out], 300000);
  } catch (e) {
    const msg = (e && e.message ? e.message : String(e)).split('\n').slice(-3).join(' ').slice(0, 200);
    log('convert: ffmpeg failed: ' + msg);
    return { body: '❌ تعذّر التحويل إلى ' + to + '\n' + name, title: '' };
  }
  if (!fs.existsSync(out)) return { body: '❌ لم يُنتج التحويل ملفًا: ' + name, title: '' };
  const size = fs.statSync(out).size;
  log('convert: ' + name + ' -> ' + to + ' (' + size + ' bytes, ' + ((Date.now() - t0) / 1000).toFixed(1) + 's)');
  const body = '🔄 ' + name + ' → ' + to + '\n' + Math.round(size / 1024) + ' KB';
  if (['png', 'jpg', 'jpeg', 'webp'].includes(to)) return { body, photo: out, title: '' };
  if (['mp4', 'webm', 'mov'].includes(to)) return { body, video: out, title: '' };
  if (['mp3', 'ogg', 'wav', 'm4a'].includes(to)) return { body, voice: out, title: '' };
  return { body, document: out, title: '' };
}

async function taskCompress(args) {
  const urls = Array.isArray(args.urls) ? args.urls : (args.url ? [args.url] : []);
  if (!urls.length) return { body: '(مهمة compress تحتاج {"urls":["...","..."]})', title: '' };
  const files = [];
  for (const u of urls) {
    const name = decodeURIComponent(String(u).split('?')[0].split('/').pop() || 'file').replace(/[^\w.\-]+/g, '_');
    const f = await downloadUrl(u, 'zip-' + Date.now() + '-' + name);
    files.push(f.path);
  }
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  const out = path.join(DOWNLOAD_DIR, 'archive-' + Date.now() + '.zip');
  runCmd('python3', ['-c', 'import sys,zipfile,os;z=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED);[z.write(p,os.path.basename(p)) for p in sys.argv[2:]];z.close()', out].concat(files));
  const size = fs.statSync(out).size;
  log('compress: ' + files.length + ' files -> ' + size + ' bytes');
  return { body: '🗜️ ' + files.length + ' ملفًا\n' + Math.round(size / 1024) + ' KB', document: out, title: '' };
}

async function taskUpscale(args) {
  const url = String(args.url || TARGET_URL || '').trim();
  const factor = String(args.factor || '2') === '4' ? 4 : 2;
  if (!url) return { body: '(مهمة upscale تحتاج {"url":"..."})', title: '' };
  const name = decodeURIComponent(url.split('?')[0].split('/').pop() || 'img.jpg');
  const f = await downloadUrl(url, 'up-' + Date.now() + '-' + name.replace(/[^\w.\-]+/g, '_'));
  const out = path.join(DOWNLOAD_DIR, 'upscaled-' + Date.now() + '.png');
  const t0 = Date.now();
  runCmd('ffmpeg', ['-y', '-i', f.path, '-vf', 'scale=iw*' + factor + ':ih*' + factor + ':flags=lanczos,unsharp=5:5:0.8:3:3:0.4', out], 300000);
  const size = fs.statSync(out).size;
  log('upscale: x' + factor + ' lanczos+unsharp, ' + size + ' bytes, ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
  return { body: '🖼️ تكبير ×' + factor + ' (lanczos، وليس ذكاءً اصطناعيًا)\n' + Math.round(size / 1024) + ' KB', photo: out, title: '' };
}

async function taskBuildGame(args) {
  const id = String(args.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!id) return { body: '(مهمة buildgame تحتاج {"id":"...","config":{...}})', title: '' };
  const cfg = args.config === undefined ? {} : args.config;
  const caption = String(args.caption || '').trim();
  const kitUrl = String(args.kit_url || KIT_URL).trim();
  const repo = process.env.GITHUB_WORKSPACE || process.cwd();
  const git = (a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const t0 = Date.now();
  let kit = '';
  try {
    const res = await fetch(kitUrl);
    if (!res.ok) {
      log('buildgame: kit fetch HTTP ' + res.status + ' from ' + kitUrl);
      return { body: '❌ تعذّر جلب قالب اللعبة (HTTP ' + res.status + ')\n' + kitUrl, title: '' };
    }
    kit = await res.text();
  } catch (e) {
    log('buildgame: kit fetch failed: ' + (e && e.message ? e.message : e));
    return { body: '❌ تعذّر جلب قالب اللعبة\n' + kitUrl, title: '' };
  }
  if (!kit.includes('__GK_CONFIG_JSON__')) {
    return { body: '❌ القالب لا يحتوي على العلامة __GK_CONFIG_JSON__', title: '' };
  }
  const json = JSON.stringify(cfg).replace(/</g, '\\u003c');
  const html = kit.split('__GK_CONFIG_JSON__').join(json);
  const rel = path.join('docs', 'games', id + '.html');
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  fs.writeFileSync(file, html);
  let sha = '';
  let pushed = false;
  try {
    git(['config', 'user.email', 'runner@users.noreply.github.com']);
    git(['config', 'user.name', 'cm7 runner']);
    if (before === html) {
      sha = git(['rev-parse', 'HEAD']);
      log('buildgame: ' + id + ' unchanged, nothing to commit');
    } else {
      git(['add', rel]);
      git(['commit', '-m', 'game ' + id]);
      git(['push', 'origin', 'HEAD:main']);
      sha = git(['rev-parse', 'HEAD']);
      pushed = true;
    }
  } catch (e) {
    const msg = (e && e.stderr ? e.stderr : (e && e.message ? e.message : String(e))).trim().slice(-300);
    log('buildgame: git failed: ' + msg);
    return { body: '❌ فشل حفظ اللعبة في المستودع\n' + msg, title: '' };
  }
  const url = PAGES_BASE + id + '.html';
  log('buildgame: ' + id + ' -> ' + url + ' commit ' + sha + (pushed ? ' pushed' : ' unchanged') + ' kit ' + kitUrl + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + 's, ' + html.length + ' bytes)');
  return {
    body: '🎮 ' + id + '\n' + url + '\n' + sha.slice(0, 7) + (caption ? '\n\n' + caption : ''),
    title: '',
  };
}

async function taskBgRemove(args) {
  const url = String(args.url || TARGET_URL || '').trim();
  if (!url) return { body: '(مهمة bgremove تحتاج {"url":"..."})', title: '' };
  const name = decodeURIComponent(url.split('?')[0].split('/').pop() || 'img.jpg');
  const f = await downloadUrl(url, 'bg-' + Date.now() + '-' + name.replace(/[^\w.\-]+/g, '_'));
  const out = path.join(DOWNLOAD_DIR, 'nobg-' + Date.now() + '.png');
  try {
    runCmd('python3', [path.join(__dirname, 'tools', 'bg_remove.py'), f.path, out], 600000);
  } catch (e) {
    const msg = (e && e.message ? e.message : String(e)).slice(0, 160);
    log('bgremove: rembg failed: ' + msg);
    return { body: '❌ تعذّر إزالة الخلفية: أداة rembg غير متاحة على الخادم.', title: '' };
  }
  const size = fs.statSync(out).size;
  log('bgremove: ' + size + ' bytes');
  return { body: '✂️ أُزيلت الخلفية\n' + Math.round(size / 1024) + ' KB', photo: out, title: '' };
}

/* ------------------------------------------------------------------ */
/* imageweb: drive a real image site in the browser                    */
/* ------------------------------------------------------------------ */

const IMAGE_SITES = {
  perchance: {
    url: 'https://perchance.org/ai-text-to-image-generator',
    inputs: ['textarea#prompt', 'textarea[placeholder*="describe" i]', 'textarea', 'input[type="text"]'],
    submits: ['button:has-text("generate")', 'button:has-text("Generate")', '#generateButton', 'button[type="submit"]', 'button'],
  },
  deepai: {
    url: 'https://deepai.org/machine-learning-model/text2img',
    inputs: ['#generate-textarea', 'textarea#generate-textarea', 'textarea'],
    submits: ['#modelSubmitButton', '#generateButton', 'button:has-text("Generate")'],
  },
  craiyon: {
    url: 'https://www.craiyon.com/',
    inputs: ['textarea', 'input[placeholder*="describe" i]', 'input[type="text"]'],
    submits: ['button:has-text("Draw")', 'button:has-text("Generate")', 'button[type="submit"]', 'button'],
  },
};

async function imageSnapshot(page) {
  return page.evaluate(() => Array.from(document.images)
    .map((i) => ({ src: i.currentSrc || i.src, w: i.naturalWidth, h: i.naturalHeight }))
    .filter((x) => x.src && x.w >= 256 && x.h >= 256 && !/logo|avatar|icon|loading/i.test(x.src)));
}

async function waitForGeneratedImage(page, timeoutMs, baseline) {
  const deadline = Date.now() + timeoutMs;
  let lastCount = -1;
  const seen = new Set(baseline || []);
  while (Date.now() < deadline) {
    const imgs = (await imageSnapshot(page)).filter((x) => !seen.has(x.src));
    if (imgs.length !== lastCount) {
      log('imageweb: ' + imgs.length + ' new candidate image(s)');
      lastCount = imgs.length;
    }
    if (imgs.length) return imgs.sort((a, b) => b.w * b.h - a.w * a.h)[0];
    await page.waitForTimeout(3000);
  }
  return null;
}

async function taskImageWeb(page, args) {
  const prompt = String(args.prompt || INSTRUCTION || '').trim();
  if (!prompt) return { body: '(مهمة imageweb تحتاج {"prompt":"..."} أو تعليمات)', title: '' };
  const siteName = String(args.site || 'deepai').toLowerCase();
  const site = IMAGE_SITES[siteName];
  if (!site) return { body: '(موقع غير معروف: ' + siteName + ')', title: '' };

  log('imageweb: opening ' + siteName + ' (' + site.url + ')');
  await page.goto(site.url, { waitUntil: 'load', timeout: 60000 }).catch(async (e) => {
    log('imageweb: load timeout, retrying domcontentloaded: ' + e.message);
    await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  });
  await page.waitForTimeout(3000);

  const input = await firstVisible(page, site.inputs);
  if (!input) {
    log('imageweb: no prompt field found on ' + page.url());
    return { body: '❌ لم أجد حقل الوصف في ' + siteName + ' (قد يطلب تسجيل دخول أو تحققًا).', title: await page.title() };
  }
  const baseline = (await imageSnapshot(page)).map((x) => x.src);
  log('imageweb: ' + baseline.length + ' image(s) already on the page before submitting');
  await input.loc.fill(prompt);
  const btn = await firstVisible(page, site.submits);
  if (btn) {
    log('imageweb: submitting with ' + btn.sel);
    await btn.loc.click({ timeout: 8000 }).catch(async () => { await input.loc.press('Enter'); });
  } else {
    log('imageweb: no submit button, pressing Enter');
    await input.loc.press('Enter');
  }

  const started = Date.now();
  const found = await waitForGeneratedImage(page, parseInt(args.timeout_ms || 240000, 10) || 240000, baseline);
  if (!found) {
    log('imageweb: no image after ' + Math.round((Date.now() - started) / 1000) + 's on ' + page.url());
    return { body: '❌ لم تظهر صورة من ' + siteName + ' خلال ' + Math.round((Date.now() - started) / 1000) + ' ثانية.\n' + prompt, title: await page.title() };
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  log('imageweb: image ready in ' + secs + 's, ' + found.w + 'x' + found.h);

  let b64 = '';
  try {
    b64 = await page.evaluate(async (src) => {
      const r = await fetch(src);
      const buf = new Uint8Array(await r.arrayBuffer());
      let out = '';
      const chunk = 0x8000;
      for (let i = 0; i < buf.length; i += chunk) out += String.fromCharCode.apply(null, buf.subarray(i, i + chunk));
      return btoa(out);
    }, found.src);
  } catch (e) {
    log('imageweb: could not read the image bytes: ' + (e && e.message ? e.message : e));
  }
  if (!b64) return { body: '❌ وُجدت الصورة لكن تعذّر تنزيلها.\n' + prompt, title: await page.title() };

  let buf = Buffer.from(b64, 'base64');
  const isPng = buf[0] === 0x89 && buf[1] === 0x50;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
  const isWebp = buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  if (!isPng && !isJpeg && isWebp) {
    const raw = path.join(DOWNLOAD_DIR, 'imageweb-' + Date.now() + '.webp');
    fs.writeFileSync(raw, buf);
    const conv = path.join(DOWNLOAD_DIR, 'imageweb-' + Date.now() + '.png');
    try {
      execFileSync('ffmpeg', ['-y', '-i', raw, conv], { stdio: 'ignore' });
      buf = fs.readFileSync(conv);
      log('imageweb: converted webp to png (' + buf.length + ' bytes)');
    } catch (e) {
      log('imageweb: webp conversion failed: ' + (e && e.message ? e.message : e));
    }
  }
  const finalPng = buf[0] === 0x89 && buf[1] === 0x50;
  const finalJpeg = buf[0] === 0xff && buf[1] === 0xd8;
  if (!finalPng && !finalJpeg) {
    log('imageweb: downloaded bytes are not a usable image (' + buf.length + ' bytes)');
    return { body: '❌ الملف الذي وصل ليس صورة صالحة.\n' + prompt, title: await page.title() };
  }
  const out = path.join(DOWNLOAD_DIR, 'imageweb-' + Date.now() + (finalPng ? '.png' : '.jpg'));
  fs.writeFileSync(out, buf);
  log('imageweb: saved ' + out + ' (' + buf.length + ' bytes, ' + found.w + 'x' + found.h + ', ' + secs + 's, ' + siteName + ')');
  return { body: args.caption || ('🎨 ' + prompt), photo: out, title: '' };
}

/* ------------------------------------------------------------------ */
/* clip: Agnes video API                                               */
/* ------------------------------------------------------------------ */

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function agnesPost(prompt, args) {
  const body = {
    model: args.model || AGNES_MODEL,
    prompt,
    mode: 'text',
    seconds: String(args.seconds || '5'),
    size: args.size || '720P',
    aspect_ratio: args.aspect_ratio || '16:9',
  };
  const res = await fetch(AGNES_BASE + '/v1/videos', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + AGNES_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* not json */ }
  return { status: res.status, text, json };
}

function agnesJobId(j) {
  if (!j) return '';
  return j.video_id || j.id || (j.data && (j.data.video_id || j.data.id)) || '';
}

async function agnesPoll(id) {
  const url = AGNES_BASE + '/agnesapi?video_id=' + encodeURIComponent(id) + '&model_name=' + encodeURIComponent(AGNES_MODEL);
  const deadline = Date.now() + 45000;
  let lastStatus = '';
  while (Date.now() < deadline) {
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + AGNES_KEY } });
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch (e) { /* not json */ }
    const status = String((j && (j.status || j.state || (j.data && j.data.status))) || '');
    if (status && status !== lastStatus) {
      log('clip: status=' + status);
      lastStatus = status;
    }
    const videoUrl = (j && (j.url || (j.data && j.data.url) || (j.result && j.result.url))) || '';
    if (videoUrl) return { ok: true, url: videoUrl };
    if (/fail|error|reject/i.test(status)) return { ok: false, reason: 'status ' + status };
    await sleep(2000);
  }
  return { ok: false, reason: 'timeout' };
}

async function renderScenes(context, prompt, n, width, height) {
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  const w = width || 1280;
  const h = height || 720;
  const words = String(prompt).split(/\s+/).filter(Boolean);
  const per = Math.max(1, Math.ceil(words.length / n));
  const files = [];
  const esc = (t) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  for (let i = 0; i < n; i++) {
    const chunk = words.slice(i * per, (i + 1) * per).join(' ') || String(prompt);
    const html = '<html dir="rtl"><body style="margin:0;width:' + w + 'px;height:' + h + 'px;display:flex;align-items:center;justify-content:center;' +
      'background:linear-gradient(135deg,#0b1220,#1e293b 60%,#0f172a);color:#f8fafc;font-family:system-ui,\'Noto Sans Arabic\',sans-serif">' +
      '<div style="text-align:center;padding:70px"><div style="font-size:' + Math.round(h / 24) + 'px;opacity:.6;letter-spacing:1px">مشهد ' + (i + 1) + ' من ' + n + '</div>' +
      '<div style="width:120px;height:6px;background:#38bdf8;margin:' + Math.round(h / 24) + 'px auto;border-radius:3px"></div>' +
      '<div style="font-size:' + Math.round(h / 11) + 'px;line-height:1.4;font-weight:600">' + esc(chunk) + '</div></div></body></html>';
    const p2 = await context.newPage();
    await p2.setViewportSize({ width: w, height: h });
    await p2.setContent(html);
    const f = path.join(DOWNLOAD_DIR, 'scene-' + (i + 1) + '.png');
    await p2.screenshot({ path: f });
    await p2.close();
    files.push(f);
  }
  return files;
}

function ffmpegAvailable() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

function composeClip(scenes, out, width, height, secondsPer, fade) {
  const fps = 30;
  const frames = Math.round(secondsPer * fps);
  const args = ['-y'];
  for (const s of scenes) args.push('-i', s);
  const parts = scenes.map((_, i) =>
    '[' + i + ':v]scale=' + width + ':' + height + ':force_original_aspect_ratio=increase,crop=' + width + ':' + height +
    ",zoompan=z='min(zoom+0.0012,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=" + frames + ':s=' + width + 'x' + height + ':fps=' + fps + ',setsar=1[v' + i + ']'
  );
  let last = 'v0';
  for (let i = 1; i < scenes.length; i++) {
    const offset = ((secondsPer - fade) * i).toFixed(2);
    const tag = i === scenes.length - 1 ? 'vout' : 'x' + i;
    parts.push('[' + last + '][v' + i + ']xfade=transition=fade:duration=' + fade + ':offset=' + offset + (i === scenes.length - 1 ? ',format=yuv420p' : '') + '[' + tag + ']');
    last = tag;
  }
  const total = (secondsPer * scenes.length - fade * (scenes.length - 1)).toFixed(2);
  args.push('-filter_complex', parts.join(';'), '-map', '[vout]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-movflags', '+faststart', '-t', total, '-an', out);
  execFileSync('ffmpeg', args, { stdio: 'ignore' });
  return out;
}

async function taskImage(args) {
  const prompt = String(args.prompt || INSTRUCTION || '').trim();
  if (!prompt) return { body: '(مهمة image تحتاج {"prompt":"..."} أو تعليمات)', title: '' };

  const w = parseInt(args.width || 1024, 10) || 1024;
  const h = parseInt(args.height || 1024, 10) || 1024;
  const model = args.model || 'turbo';
  const seed = args.seed || Math.floor(Math.random() * 1e9);
  const url = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(prompt) +
    '?width=' + w + '&height=' + h + '&nologo=true&model=' + encodeURIComponent(model) + '&seed=' + seed;

  const res = await fetch(url, { headers: { 'User-Agent': 'cm7-agent/1.0', Accept: 'image/*' } });
  const buf = Buffer.from(await res.arrayBuffer());
  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  const isJpeg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8;
  const isPng = buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50;

  if (!res.ok || !ct.startsWith('image/') || !(isJpeg || isPng)) {
    const firstLine = buf.toString('utf8', 0, 300).split('\n')[0].slice(0, 160);
    log('image: HTTP ' + res.status + ' content-type=' + ct + ' bytes=' + buf.length + ' first-line=' + firstLine);
    const why = res.status === 402
      ? 'المزوّد رفض الطلب (402، لا رصيد من هذه الشبكة).'
      : res.status === 429
        ? 'المزوّد يحدّ الطلبات الآن (429).'
        : 'لم يصل ملف صورة (HTTP ' + res.status + ').';
    return { body: '❌ تعذّر توليد الصورة: ' + why + '\n' + prompt, title: '' };
  }

  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  const ext = isPng ? '.png' : '.jpg';
  const out = path.join(DOWNLOAD_DIR, 'image-' + Date.now() + ext);
  fs.writeFileSync(out, buf);
  log('image: saved ' + out + ' (' + buf.length + ' bytes, ' + ct + ')');
  const caption = args.caption || ('🖼️ ' + prompt);
  return { body: caption, photo: out, title: '' };
}

async function agnesAttempt(prompt, args) {
  if (!AGNES_KEY) return { ok: false, reason: 'no-key' };
  let create = await agnesPost(prompt, args);

  if (create.status === 429) {
    log('clip: 429 from provider edge, retrying once');
    await sleep(3000);
    create = await agnesPost(prompt, args);
    if (create.status === 429) return { ok: false, reason: 'blocked-429' };
  }

  if (create.status === 503) {
    await sleep(4000);
    create = await agnesPost(prompt, args);
    if (create.status === 503) return { ok: false, reason: 'queue-full' };
  }

  if (create.status === 401) return { ok: false, reason: 'bad-key' };
  if (create.status !== 200 && create.status !== 201) {
    log('clip: create failed HTTP ' + create.status + ' body=' + String(create.text || '').slice(0, 200));
    return { ok: false, reason: 'http-' + create.status };
  }

  const id = agnesJobId(create.json);
  if (!id) return { ok: false, reason: 'no-job-id' };
  log('clip: job ' + id + ', polling');

  const poll = await agnesPoll(id);
  if (!poll.ok) return { ok: false, reason: poll.reason };

  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  const out = path.join(DOWNLOAD_DIR, 'clip-agnes-' + id + '.mp4');
  const res = await fetch(poll.url);
  if (!res.ok) return { ok: false, reason: 'download-' + res.status };
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(out, buf);
  log('clip: agnes downloaded ' + buf.length + ' bytes');
  return { ok: true, file: out };
}

async function taskClip(page, args) {
  const prompt = String(args.prompt || INSTRUCTION || '').trim();
  const context = page.context();
  const vertical = String(args.orientation || '').toLowerCase() === 'vertical' || args.vertical === true;
  const W = vertical ? 720 : 1280;
  const H = vertical ? 1280 : 720;

  if (!prompt) {
    return { body: '(مهمة clip تحتاج {"prompt":"..."} أو تعليمات في instruction)', title: '' };
  }

  const asAlbum = async (note) => {
    const files = await renderScenes(context, prompt, 4, W, H);
    const caps = [note + '\n' + prompt].concat([2, 3, 4].map((i) => 'مشهد ' + i + ' من 4'));
    return { body: note, album: files, albumCaptions: caps, title: '' };
  };

  const asLocalVideo = async (note) => {
    const scenes = await renderScenes(context, prompt, 4, W, H);
    const out = path.join(DOWNLOAD_DIR, 'clip-local-' + Date.now() + '.mp4');
    composeClip(scenes, out, W, H, 2, 0.5);
    const size = fs.statSync(out).size;
    log('clip: composed locally ' + out + ' (' + size + ' bytes)');
    return { body: '🎬 الفيديو جاهز' + (note ? '\n' + note : '') + '\n' + prompt, video: out, title: '' };
  };

  if (args.album_test) return asAlbum('🎬 اختبار المسار البديل: ألبوم من أربعة مشاهد.');

  const agnes = await agnesAttempt(prompt, args).catch((e) => {
    log('clip: agnes path error: ' + (e && e.message ? e.message : e));
    return { ok: false, reason: 'exception' };
  });

  if (agnes.ok) {
    return { body: '🎬 الفيديو جاهز (Agnes)\n' + prompt, video: agnes.file, title: '' };
  }

  const note = agnes.reason === 'bad-key'
    ? 'تعذّر استخدام Agnes (مفتاح غير صحيح)، لذلك صنعت الفيديو محليًا.'
    : agnes.reason === 'queue-full'
      ? 'المزوّد مشغول، لذلك صنعت الفيديو محليًا.'
      : agnes.reason === 'no-key'
        ? ''
        : 'المزوّد لم يتعاون، لذلك صنعت الفيديو محليًا.';
  log('clip: agnes unavailable (' + agnes.reason + '), composing locally with ffmpeg');

  try {
    return await asLocalVideo(note);
  } catch (e) {
    log('clip: local composition failed: ' + (e && e.message ? e.message : e));
    return asAlbum('🎬 تعذّر إنشاء الفيديو، وهذه أربعة مشاهد بديلة.');
  }
}

/* ------------------------------------------------------------------ */
/* tasks                                                               */
/* ------------------------------------------------------------------ */

async function runTask(page, name, args) {
  switch (name) {
    case 'summarise': {
      const title = await page.title();
      const text = await pageText(page);
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 8);
      return { body: lines.join('\n'), title };
    }

    case 'extract_text': {
      const text = await elementText(page, args.selector);
      return { body: clip(text, MAX_TEXT) || '(لا يوجد نص في العنصر المحدد)', title: await page.title() };
    }

    case 'extract_links': {
      const limit = Math.min(parseInt(args.limit || 40, 10) || 40, 100);
      const items = await page.evaluate((lim) => {
        const out = [];
        const seen = new Set();
        for (const a of document.querySelectorAll('a[href]')) {
          const href = a.href;
          if (!href || href.startsWith('javascript:')) continue;
          if (seen.has(href)) continue;
          seen.add(href);
          const text = (a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 90);
          out.push(text ? text + ' — ' + href : href);
          if (out.length >= lim) break;
        }
        return out;
      }, limit);
      return { body: items.length ? items.join('\n') : '(لا توجد روابط)', title: await page.title() };
    }

    case 'extract_table': {
      const index = parseInt(args.index || 0, 10) || 0;
      const rows = await page.evaluate((idx) => {
        const tables = Array.from(document.querySelectorAll('table'));
        const t = tables[idx];
        if (!t) return null;
        return Array.from(t.querySelectorAll('tr')).slice(0, 60).map((tr) =>
          Array.from(tr.querySelectorAll('th,td')).map((c) => (c.innerText || '').replace(/\s+/g, ' ').trim()).join(' | ')
        ).filter(Boolean);
      }, index);
      if (!rows) return { body: '(لا يوجد جدول رقم ' + index + ' في الصفحة)', title: await page.title() };
      return { body: clip(rows.join('\n'), MAX_TEXT), title: await page.title() };
    }

    case 'check_price': {
      const text = await elementText(page, args.selector);
      const re = /(?:(?:SAR|USD|EUR|TRY|AED|EGP)\s?\d[\d.,]*|[$€£¥₺]\s?\d[\d.,]*|\d[\d.,]*\s?(?:SAR|USD|EUR|TRY|AED|EGP|ر\.?س|ريال|درهم|دولار|يورو|ليرة))/g;
      const found = Array.from(new Set((text.match(re) || []).map((s) => s.replace(/\s+/g, ' ').trim()))).slice(0, 20);
      return {
        body: found.length ? found.join('\n') : '(لم أجد أسعارًا في هذه الصفحة)',
        title: await page.title(),
      };
    }

    case 'search_in_site': {
      const q = String(args.query || '').trim();
      if (!q) return { body: '(search_in_site يحتاج {"query":"..."})', title: await page.title() };
      const sel = args.input_selector || 'input[type="search"], input[name="q"], input[name="query"], input[name="s"], input[type="text"]';
      const input = page.locator(sel).first();
      if ((await input.count()) === 0) return { body: '(لم أجد حقل بحث في الصفحة)', title: await page.title() };
      await input.fill(q);
      if (args.submit_selector) {
        await page.locator(args.submit_selector).first().click();
      } else {
        await input.press('Enter');
      }
      await page.waitForTimeout(parseInt(args.wait_ms || 4000, 10) || 4000);
      const text = await pageText(page);
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 12);
      return { body: 'بحث عن: ' + q + '\n\n' + lines.join('\n'), title: await page.title() };
    }

    case 'fill_form': {
      const fields = Array.isArray(args.fields) ? args.fields : [];
      if (!fields.length) return { body: '(fill_form يحتاج {"fields":[{"selector":"...","value":"..."}]})', title: await page.title() };
      const done = [];
      for (const f of fields) {
        if (!f || !f.selector) continue;
        const loc = page.locator(f.selector).first();
        if ((await loc.count()) === 0) { done.push('لم أجد: ' + f.selector); continue; }
        await loc.fill(String(f.value == null ? '' : f.value));
        done.push('تم التعبئة: ' + f.selector);
      }
      if (args.submit_selector) {
        await page.locator(args.submit_selector).first().click();
        done.push('تم الضغط على: ' + args.submit_selector);
        await page.waitForTimeout(parseInt(args.wait_ms || 4000, 10) || 4000);
      }
      const text = await pageText(page);
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 8);
      return { body: done.join('\n') + '\n\nبعد التنفيذ:\n' + lines.join('\n'), title: await page.title() };
    }

    case 'click_sequence': {
      const selectors = Array.isArray(args.selectors) ? args.selectors : [];
      if (!selectors.length) return { body: '(click_sequence يحتاج {"selectors":["...","..."]})', title: await page.title() };
      const done = [];
      for (const s of selectors) {
        const loc = page.locator(s).first();
        if ((await loc.count()) === 0) { done.push('لم أجد: ' + s); continue; }
        await loc.click();
        done.push('تم الضغط: ' + s);
        await page.waitForTimeout(parseInt(args.wait_ms || 1500, 10) || 1500);
      }
      const text = await pageText(page);
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 8);
      return { body: done.join('\n') + '\n\nبعد التنفيذ:\n' + lines.join('\n'), title: await page.title() };
    }

    case 'wait_and_read': {
      const sel = args.selector;
      if (!sel) return { body: '(wait_and_read يحتاج {"selector":"..."})', title: await page.title() };
      try {
        await page.waitForSelector(sel, { timeout: parseInt(args.timeout_ms || 30000, 10) || 30000 });
      } catch (e) {
        return { body: '(انتهت المدة ولم يظهر العنصر: ' + sel + ')', title: await page.title() };
      }
      const text = await elementText(page, sel);
      return { body: clip(text, MAX_TEXT) || '(العنصر ظهر لكنه فارغ)', title: await page.title() };
    }

    case 'screenshot': {
      await page.screenshot({ path: SHOT, fullPage: true });
      const text = await pageText(page);
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 5);
      return { body: lines.join('\n'), title: await page.title(), image: true };
    }

    case 'login': {
      return taskLogin(page);
    }

    case 'clip': {
      return taskClip(page, args);
    }

    case 'image': {
      return taskImage(args);
    }

    case 'imageweb': {
      return taskImageWeb(page, args);
    }

    case 'tts': {
      return taskTts(args);
    }

    case 'doc_read': {
      return taskDocRead(args);
    }

    case 'convert': {
      return taskConvert(args);
    }

    case 'compress': {
      return taskCompress(args);
    }

    case 'upscale': {
      return taskUpscale(args);
    }

    case 'bgremove': {
      return taskBgRemove(args);
    }

    case 'buildgame': {
      return taskBuildGame(args);
    }

    case 'godot_build': {
      return taskGodotBuild(args);
    }

    case 'download_file': {
      fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
      const sel = args.selector || 'a[href]';
      const loc = page.locator(sel).first();
      if ((await loc.count()) === 0) return { body: '(لم أجد رابطًا للتنزيل: ' + sel + ')', title: await page.title() };
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: parseInt(args.timeout_ms || 45000, 10) || 45000 }),
        loc.click(),
      ]);
      const name = (download.suggestedFilename() || 'download.bin').replace(/[^\w.\-]+/g, '_');
      const target = path.join(DOWNLOAD_DIR, name);
      await download.saveAs(target);
      const buf = fs.readFileSync(target);
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      const size = buf.length;
      const isText = /\.(txt|csv|json|md|log|xml|html?|ya?ml)$/i.test(name) || (size < 200000 && !buf.includes(0));
      let preview = '';
      if (isText) {
        const txt = buf.toString('utf8', 0, Math.min(size, 4000));
        preview = clip(txt, 800);
      }
      const secretHit = isText && maskSecrets(preview).count > 0;
      const body = ['تم تنزيل: ' + name, 'الحجم: ' + size + ' بايت', 'sha256: ' + sha.slice(0, 16) + '…']
        .concat(preview && !secretHit ? ['', preview] : [])
        .join('\n');
      if (!secretHit && size <= 20 * 1024 * 1024) {
        return { body, title: await page.title(), document: target };
      }
      return { body: body + (secretHit ? '\n\n🔒 الملف يحتوي ما يبدو مفتاحًا، لم أرسله.' : ''), title: await page.title() };
    }

    default:
      return { body: '(مهمة غير معروفة: ' + name + ')\nالمهام المتاحة: ' + TASK_NAMES.join(', '), title: await page.title() };
  }
}

/* ------------------------------------------------------------------ */
/* session                                                             */
/* ------------------------------------------------------------------ */

function loadStorageState() {
  if (!SESSION_STATE) {
    if (SESSION_NAME) console.log('session secret "' + SESSION_NAME + '" is empty or missing');
    return null;
  }
  try {
    const json = Buffer.from(SESSION_STATE, 'base64').toString('utf8');
    const state = JSON.parse(json);
    console.log('session loaded from ' + (SESSION_NAME || 'SESSION_STATE') + ': cookies=' + ((state.cookies || []).length) + ' origins=' + ((state.origins || []).length));
    return state;
  } catch (e) {
    console.log('session secret could not be parsed as base64 storageState JSON: ' + e.message);
    return null;
  }
}

async function reportJob(state) {
  if (!JOB_ID) return;
  try {
    const res = await fetch(JOB_DONE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-runner-key': RUNNER_FETCH_KEY },
      body: JSON.stringify({
        chat: CHAT_ID, id: JOB_ID, state,
        delivered: DELIVERY.delivered, sent_kind: DELIVERY.sent_kind, message_id: DELIVERY.message_id,
      }),
    });
    log('jobdone: HTTP ' + res.status + ' state=' + state + ' delivered=' + DELIVERY.delivered + ' kind=' + (DELIVERY.sent_kind || 'null') + ' message_id=' + DELIVERY.message_id);
  } catch (e) {
    log('jobdone failed: ' + (e && e.message ? e.message : e));
  }
}

/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */

function headerFor(task, title) {
  const parts = ['🤖 المهمة: ' + task];
  if (title) parts.push('العنوان: ' + title);
  parts.push('الرابط: ' + TARGET_URL);
  if (INSTRUCTION) parts.push('التعليمات: ' + INSTRUCTION);
  parts.push('الوقت: ' + stamp());
  return parts.join('\n');
}

async function deliver(result, task, page) {
  const head = headerFor(task, result.title);
  const body = head + '\n\n' + (result.body || '');
  if (result.voice) {
    await sendVoiceFile(result.voice, body);
  } else if (result.photo) {
    await sendPhotoFile(result.photo, body);
  } else if (result.video) {
    await sendVideo(result.video, body);
  } else if (result.album) {
    await sendMediaGroup(result.album, result.albumCaptions || body);
  } else if (result.document) {
    await sendDocument(result.document, body);
  } else if (result.image || SEND_IMAGE) {
    if (!result.image && page) await page.screenshot({ path: SHOT, fullPage: true });
    await sendPhoto(body);
  } else {
    await sendMessage(body);
  }
  return crypto.createHash('sha256').update(body).digest('hex');
}

(async () => {
  const localHour = parseInt(new Intl.DateTimeFormat('en-GB', { timeZone: QUIET_TZ, hour: '2-digit', hour12: false }).format(new Date()), 10);
  const quiet = localHour >= QUIET_FROM || localHour < QUIET_TO;
  if (quiet && !DRY_RUN && !FORCE_LIVE && !ALLOW_LIVE) {
    console.log('refused: quiet hours in ' + QUIET_TZ + ' (local hour ' + localHour + '), task=' + TASK + ' without dry_run=true, allow_live=true or force_live=true. Nothing was run and nothing was sent.');
    await reportJob('failed');
    process.exit(1);
  }
  console.log('run task=' + TASK + ' url=' + TARGET_URL + ' send_image=' + SEND_IMAGE + (WATCH ? ' watch' : '') + (DRY_RUN ? ' dry-run (' + DRY_RUN_REASON + ')' : ' LIVE'));
  if (!TASK_NAMES.includes(TASK)) {
    await sendMessage('🤖 مهمة غير معروفة: ' + TASK + '\nالمهام المتاحة: ' + TASK_NAMES.join(', '));
    await reportJob('failed');
    process.exit(1);
  }

  const chat = await getChat();
  if (!chat.ok) {
    console.error('Chat id does not resolve for this bot; not sending anything.');
    process.exit(1);
  }

  if (TASK === 'login' && CRED_FETCH_URL) {
    const fetched = await fetchCredentials();
    if (!fetched.ok) {
      const reason = fetched.status === -1
        ? '🔒 بيانات الدخول محفوظة لموقع آخر (' + (fetched.site || 'غير معروف') + ')، وهذا الرابط (' + (fetched.target || '') + '). لن أستخدمها هنا.'
        : fetched.status === 410
        ? '⌛ انتهت صلاحية رابط الدخول: استُخدم مرة واحدة أو مرّ أكثر من 10 دقائق.\nاطلب تسجيل الدخول من جديد.'
        : fetched.status === 404
          ? '⚠️ ما في حساب محفوظ لهالموقع.'
          : fetched.status === 401
            ? '🔑 رمز التشغيل غير صحيح، ولم يُستهلك الرابط. أعد المحاولة برمز صحيح.'
            : fetched.status === 405
              ? '⚠️ تعذّر جلب بيانات الدخول: طريقة الطلب غير صحيحة.'
              : '⚠️ تعذّر جلب بيانات الدخول لهذا التشغيل.';
      await sendMessage(reason);
      console.log('login: credential fetch failed (status ' + fetched.status + '), stopping');
      await reportJob('failed');
      process.exit(1);
    }
  }

  const storageState = loadStorageState();
  const browser = await chromium.launch({ args: ['--no-sandbox'], ...(BROWSER_CHANNEL ? { channel: BROWSER_CHANNEL } : {}) });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'ar',
    ...(storageState ? { storageState } : {}),
  });
  const page = await context.newPage();

  try {
    if (!['clip', 'image', 'imageweb', 'tts', 'doc_read', 'convert', 'compress', 'upscale', 'bgremove', 'buildgame', 'godot_build'].includes(TASK)) {
      await page.goto(TARGET_URL, { waitUntil: 'load', timeout: 60000 }).catch(async (e) => {
      console.log('goto load timed out, retrying with domcontentloaded: ' + e.message);
      await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    });
    await page.waitForTimeout(2000);

    const hasPassword = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('input[type="password"]'));
      return els.some((e) => {
        const r = e.getBoundingClientRect();
        const st = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
      });
    });
    const text = await pageText(page);
    if (TASK !== 'login' && looksLikeLoginWall(page.url(), text, hasPassword)) {
      const why = storageState
        ? 'الجلسة انتهت أو انتهت صلاحيتها، والصفحة تطلب تسجيل الدخول من جديد.'
        : 'الصفحة تطلب تسجيل الدخول ولا توجد جلسة محفوظة لهذا الموقع.';
      await sendMessage('🔒 الجلسة انتهت\n' + why + '\n\nالرابط: ' + page.url() +
        '\n\nلن أحاول تجاوز تسجيل الدخول. أضف أو جدّد الـ secret ' + (SESSION_NAME || 'SESSION_<SITE>') + ' ثم أعد التشغيل.');
      console.log('login wall detected, stopping');
      await browser.close();
      await reportJob('failed');
      process.exit(1);
    }

    }
    const first = await runTask(page, TASK, TASK_ARGS);
    let lastHash = await deliver(first, TASK, page);
    console.log('delivered');

    if (WATCH) {
      for (let i = 2; i <= MAX_CHECKS; i++) {
        console.log('watch: waiting ' + INTERVAL + 's before check ' + i + '/' + MAX_CHECKS);
        await page.waitForTimeout(INTERVAL * 1000);
        await page.reload({ waitUntil: 'load', timeout: 60000 }).catch(() => {});
        await page.waitForTimeout(1500);
        const next = await runTask(page, TASK, TASK_ARGS);
        const nextHash = crypto.createHash('sha256').update(headerFor(TASK, next.title) + '\n\n' + (next.body || '')).digest('hex');
        if (nextHash !== lastHash) {
          lastHash = nextHash;
          await deliver(next, TASK, page);
          console.log('watch: change detected, sent update');
        } else {
          console.log('watch: no change');
        }
      }
    }
  } finally {
    await browser.close();
  }
  await reportJob('done');
  console.log('done');
})().catch(async (e) => {
  console.error('runner failed: ' + (e && e.stack ? e.stack : e));
  await reportJob('failed');
  process.exit(1);
});
