extends WorldEnvironment

@export var panorama: Texture2D


func _ready() -> void:
	var material := PanoramaSkyMaterial.new()
	# Choose the cache slot before the sky requests the material RID.
	material.filter = not OS.get_cmdline_args().has("--sky-nearest")
	material.panorama = panorama
	var sky := Sky.new()
	sky.sky_material = material
	environment = Environment.new()
	environment.background_mode = Environment.BG_SKY
	environment.sky = sky
	print("[Panorama] filter=", material.filter)
