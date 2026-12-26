import bpy, os, addon_utils, traceback
out = "/tmp/gdtest/cube.gltf"
try:
    addon_utils.enable("io_scene_gltf2", default_set=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_cube_add()
    bpy.ops.export_scene.gltf(filepath=out, export_format="GLTF_SEPARATE")
except Exception:
    traceback.print_exc()
print("GLTF_EXISTS", os.path.exists(out), os.path.getsize(out) if os.path.exists(out) else 0)
