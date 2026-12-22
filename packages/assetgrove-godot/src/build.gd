# The Godot pack's build script (@clockgrove/assetgrove-godot): an editor plugin of the scratch
# project the pack lays out for one hand-off. Godot's headless editor imports the media; this
# script first checks that it runs on the Godot release the input names (the pinned 4.7.2-stable),
# then builds the resource the input asks for through Godot's API from the input the pack wrote as
# data: a SpriteFrames (godot:sprite-frames), or a TileSet of any tile sheet (godot:tile-set,
# `"build": "tile-set"`: an atlas source of the sheet's grid, with a terrain set in the input's
# terrain mode, whichever the layout, for the tiles that carry terrain data, and for a sheet with
# cell labels custom data and whole-cell collision);
# or, for a glTF scene (godot:gltf, `"build": "gltf"`), it applies a fresh source's import options,
# reimports it and checks the imported scene against what the asset declares; or, for audio
# (godot:audio, `"build": "audio"`), it reads the imported stream's loop points and tempo back
# against the version's and builds a variant set's AudioStreamRandomizer and a layer set's AudioStreamSynchronized. For a SpriteFrames
# or a TileSet it first applies the input's import options to the `.import` of each fresh source
# (one the target had no `.import` for), reimports them and checks the options held.
# It saves it with ResourceSaver (keeping the target's UID when it had one), reloads it with
# ResourceLoader and checks what came back. It writes `.assetgrove-godot/result.json` and quits:
# 0 when everything held, 1 otherwise. Every failure is also printed as an ERROR line, which the
# pack treats as a failed run whatever the exit code.
@tool
extends EditorPlugin

const INPUT := "res://.assetgrove-godot/input.json"
const RESULT := "res://.assetgrove-godot/result.json"
## How long the editor may take to import the media before the run gives up.
const IMPORT_TIMEOUT_MS := 240000
## The metadata key of the SpriteFrames record of what the preset wrote.
const META := &"assetgrove_godot"
## The peering bit of each neighbour of a square tile, by its name in the input.
const NEIGHBOURS := {
	"n": TileSet.CELL_NEIGHBOR_TOP_SIDE,
	"ne": TileSet.CELL_NEIGHBOR_TOP_RIGHT_CORNER,
	"e": TileSet.CELL_NEIGHBOR_RIGHT_SIDE,
	"se": TileSet.CELL_NEIGHBOR_BOTTOM_RIGHT_CORNER,
	"s": TileSet.CELL_NEIGHBOR_BOTTOM_SIDE,
	"sw": TileSet.CELL_NEIGHBOR_BOTTOM_LEFT_CORNER,
	"w": TileSet.CELL_NEIGHBOR_LEFT_SIDE,
	"nw": TileSet.CELL_NEIGHBOR_TOP_LEFT_CORNER,
}

## The custom data layers of a labelled sheet and their types, in the order they are added.
const LABEL_LAYERS := {"kind": TYPE_STRING, "walkable": TYPE_BOOL, "draw": TYPE_STRING}
## The TileSet metadata key that records the custom data layers the preset added for cell labels
## and, by the texture path of each atlas source it owns, the tiles it blocked there; the physics
## material of the preset's own physics layer carries it too, as the layer's stamp.
const LABEL_META := &"assetgrove_godot_labels"

var _errors: PackedStringArray = []


func _enter_tree() -> void:
	_run.call_deferred()


func _fail(message: String) -> void:
	_errors.append(message)
	push_error("assetgrove-godot: " + message)


func _run() -> void:
	var result := {}
	var input = _read_input()
	if input != null:
		_check_version(input)
	if input != null and _errors.is_empty():
		await _wait_for_import(input)
		var build := String(input.get("build", ""))
		if _errors.is_empty() and build != "gltf":
			await _apply_import_options(input.get("fresh", []), input.get("options", {}))
		if _errors.is_empty():
			if build == "tile-set":
				result = _build_tile_set(input)
			elif build == "gltf":
				result = await _import_gltf(input)
			elif build == "audio":
				result = _build_audio(input)
			else:
				result = _build_frames(input)
	result["errors"] = _errors
	result["ok"] = _errors.is_empty()
	var out := FileAccess.open(RESULT, FileAccess.WRITE)
	if out == null:
		push_error("assetgrove-godot: cannot write the result")
	else:
		out.store_string(JSON.stringify(result, "  "))
		out.close()
	get_tree().quit(0 if _errors.is_empty() else 1)


func _read_input():
	var text := FileAccess.get_file_as_string(INPUT)
	var input = JSON.parse_string(text)
	if typeof(input) != TYPE_DICTIONARY:
		_fail("the input is not a JSON object")
		return null
	return input


## Fails unless this Godot is the release the input names, such as `4.7.2-stable`.
func _check_version(input: Dictionary) -> void:
	var info := Engine.get_version_info()
	var running := "%d.%d.%d-%s" % [info["major"], info["minor"], info["patch"], info["status"]]
	if running != String(input.get("godot", "")):
		_fail("this is Godot %s, not the pinned %s" % [running, input.get("godot", "")])


## Waits until the editor's file system has scanned and imported every file the build loads:
## each has its `.import`, and every file that `.import` remaps it to exists.
func _wait_for_import(input: Dictionary) -> void:
	var fs := EditorInterface.get_resource_filesystem()
	var paths: Array = []
	if input.has("imports"):
		paths = input["imports"]
	elif input.has("scene"):
		paths.append(String(input["scene"]))
	else:
		for animation in input["animations"]:
			paths.append(String(animation["texture"]))
	var started := Time.get_ticks_msec()
	while true:
		var pending := fs.is_scanning()
		for path in paths:
			if not _imported(String(path)):
				pending = true
		if not pending:
			return
		if Time.get_ticks_msec() - started > IMPORT_TIMEOUT_MS:
			_fail("the editor did not import the media in time")
			return
		await get_tree().process_frame


func _imported(path: String) -> bool:
	if not FileAccess.file_exists(path + ".import"):
		return false
	var config := ConfigFile.new()
	if config.load(path + ".import") != OK or not config.has_section("remap"):
		return true
	for key in config.get_section_keys("remap"):
		if key.begins_with("path") and not FileAccess.file_exists(String(config.get_value("remap", key))):
			return false
	return true


## Builds the SpriteFrames. A new one has one animation per input family. An existing one is
## loaded and merged into: only the animations named after the input's families are replaced, and
## only when the developer has not changed them since the preset wrote them (`_conflicts`); every
## other animation, property and metadata key stays as it was. The preset records what it wrote in
## the resource's `assetgrove_godot` metadata.
func _build_frames(input: Dictionary) -> Dictionary:
	var path := String(input["resource"])
	var frames: SpriteFrames
	if bool(input.get("existing", false)):
		var existing = ResourceLoader.load(path, "SpriteFrames", ResourceLoader.CACHE_MODE_IGNORE)
		if not (existing is SpriteFrames):
			_fail("ResourceLoader could not load the existing %s as SpriteFrames" % path)
			return {}
		frames = existing
	else:
		frames = SpriteFrames.new()
		frames.remove_animation(&"default")
	var record := _record(frames)
	var conflicts := _conflicts(path, frames, record, input)
	if not conflicts.is_empty():
		_errors.append_array(conflicts)
		return {"conflicts": Array(conflicts)}
	# Families not in this hand-off keep what the preset last wrote for them.
	var written := {}
	var kept = record.get("animations", {})
	if kept is Dictionary:
		written = (kept as Dictionary).duplicate(true)
	var textures := {}
	for animation in input["animations"]:
		var name := StringName(animation["name"])
		var texture_path := String(animation["texture"])
		var shape := _shape(animation, written.get(String(name), {}), input)
		var frame_width := int(shape["width"])
		var frame_height := int(shape["height"])
		var speed := float(shape["speed"])
		var texture = ResourceLoader.load(texture_path, "Texture2D")
		if not (texture is Texture2D):
			_fail("%s did not load as a texture" % texture_path)
			continue
		var size: Vector2 = texture.get_size()
		if int(size.y) != frame_height or int(size.x) % frame_width != 0 or int(size.x) == 0:
			_fail(
				(
					"%s is %dx%d, not a row of %dx%d frames"
					% [texture_path, size.x, size.y, frame_width, frame_height]
				)
			)
			continue
		var count := int(size.x) / frame_width
		if frames.has_animation(name):
			frames.remove_animation(name)
		frames.add_animation(name)
		frames.set_animation_speed(name, speed)
		frames.set_animation_loop(name, bool(animation["loop"]))
		var playback: Array = shape["playback"]
		var length := count if playback.is_empty() else playback.size()
		for i in length:
			var cell: int = i if playback.is_empty() else int(playback[i][0])
			if cell < 0 or cell >= count:
				_fail("animation %s needs cell %d outside %s" % [name, cell, texture_path])
				return {}
			var region := AtlasTexture.new()
			region.atlas = texture
			region.region = Rect2(cell * frame_width, 0, frame_width, frame_height)
			frames.add_frame(name, region, 1.0 if playback.is_empty() else float(playback[i][1]))
		written[String(name)] = {
			"texture": texture_path,
			"frames": length,
			"playback": playback,
			"width": frame_width,
			"height": frame_height,
			"speed": speed,
			"loop": bool(animation["loop"]),
		}
		textures[texture_path] = ResourceUID.id_to_text(ResourceLoader.get_resource_uid(texture_path))
	if not _errors.is_empty():
		return {}
	record["animations"] = written
	frames.set_meta(META, record)
	var expected := {}
	for name in frames.get_animation_names():
		expected[String(name)] = frames.get_frame_count(name)
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(path.get_base_dir()))
	var saved := ResourceSaver.save(frames, path)
	if saved != OK:
		_fail("ResourceSaver could not save %s: %s" % [path, error_string(saved)])
		return {}
	if not _keep_uid(path, input.get("uid")):
		return {}
	return _reload(path, expected, record, input, textures)


## The preset's record in the resource's metadata, a copy; keys other than `animations` are the
## developer's and stay.
func _record(frames: SpriteFrames) -> Dictionary:
	var meta = frames.get_meta(META, {})
	if meta is Dictionary:
		return (meta as Dictionary).duplicate()
	return {}


## The frame size and speed of `animation`: its own, else what the resource's record wrote for it
## (`wrote`), else the input's.
func _shape(animation: Dictionary, wrote, input: Dictionary) -> Dictionary:
	if not (wrote is Dictionary):
		wrote = {}
	return {
		"width": int(animation.get("frameWidth", wrote.get("width", input["frameWidth"]))),
		"height": int(animation.get("frameHeight", wrote.get("height", input["frameHeight"]))),
		"speed": float(animation.get("speed", wrote.get("speed", input["speed"]))),
		# A known layout replaces even a previous non-uniform cycle with its own.
		"playback": animation.get("playback", []) if animation.has("frameWidth") else wrote.get("playback", []),
	}


## What differs between the input's family animations that `frames` already has and what the
## preset last wrote: its record's entry, or for a resource from before the record, the preset's
## own shape (the input's texture, the frame count of the strip the target held before, else the
## animation's current one, the input's frame size, speed and loop). One sentence each, its numbers written by `_number`.
func _conflicts(
	path: String,
	frames: SpriteFrames,
	record: Dictionary,
	input: Dictionary
) -> PackedStringArray:
	var conflicts := PackedStringArray()
	var written = record.get("animations", {})
	if not (written is Dictionary):
		written = {}
	for animation in input["animations"]:
		var name := StringName(animation["name"])
		if not frames.has_animation(name):
			continue
		var wrote = written.get(String(name), {})
		if not (wrote is Dictionary):
			wrote = {}
		var texture_path := String(wrote.get("texture", animation["texture"]))
		var before = animation.get("previousFrames", frames.get_frame_count(name))
		var count := int(wrote.get("frames", before))
		var shape := _shape(animation, {}, input)
		var width := int(wrote.get("width", shape["width"]))
		var height := int(wrote.get("height", shape["height"]))
		var speed := float(wrote.get("speed", shape["speed"]))
		var loops := bool(wrote.get("loop", animation["loop"]))
		var where := path.trim_prefix("res://")
		var now_speed := frames.get_animation_speed(name)
		if not is_equal_approx(now_speed, speed):
			conflicts.append(
				'animation "%s": speed is %s in %s, the preset wrote %s'
				% [name, _number(now_speed), where, _number(speed)]
			)
		if frames.get_animation_loop(name) != loops:
			conflicts.append(
				'animation "%s": loop is %s in %s, the preset wrote %s'
				% [name, frames.get_animation_loop(name), where, loops]
			)
		if frames.get_frame_count(name) != count:
			conflicts.append(
				'animation "%s": it has %d frames in %s, the preset wrote %d'
				% [name, frames.get_frame_count(name), where, count]
			)
			continue
		var playback: Array = wrote.get("playback", [])
		if not playback.is_empty() and playback.size() != count:
			conflicts.append('animation "%s": invalid playback record in %s' % [name, where])
			continue
		for i in count:
			var step: Array = [i, 1.0] if playback.is_empty() else playback[i]
			var problem := _frame_problem(frames, name, i, texture_path, width, height, step)
			if problem != "":
				conflicts.append('animation "%s": frame %d %s in %s' % [name, i, problem, where])
				break
	return conflicts


## What is not as the preset wrote it in frame `index` of `name`, or "" when it is as written.
func _frame_problem(
	frames: SpriteFrames,
	name: StringName,
	index: int,
	texture_path: String,
	frame_width: int,
	frame_height: int,
	step: Array
) -> String:
	var frame = frames.get_frame_texture(name, index)
	if not (frame is AtlasTexture):
		return "is not an atlas region"
	if frame.atlas == null or frame.atlas.resource_path != texture_path:
		return "is not a region of %s" % texture_path
	var region := Rect2(int(step[0]) * frame_width, 0, frame_width, frame_height)
	if frame.region != region:
		return "is the region %s, the preset wrote %s" % [_rect(frame.region), _rect(region)]
	var duration := frames.get_frame_duration(name, index)
	if not is_equal_approx(duration, float(step[1])):
		return "has duration %s, the preset wrote %s" % [_number(duration), _number(float(step[1]))]
	return ""


## `value` as a conflict sentence writes it, the same in every Godot version: a whole number
## without a decimal (`3`), any other with up to three decimals and no trailing zeros (`2.5`).
func _number(value: float) -> String:
	if is_equal_approx(value, roundf(value)):
		return "%d" % int(roundf(value))
	return String.num(value, 3)


## `rect` as a conflict sentence writes it: `x,y wxh` in `_number`s.
func _rect(rect: Rect2) -> String:
	return (
		"%s,%s %sx%s"
		% [_number(rect.position.x), _number(rect.position.y), _number(rect.size.x), _number(rect.size.y)]
	)


## Reloads the saved resource from disk and checks it holds what was built: every animation with
## its frame count, and each family animation's frames as atlas regions. A developer's animation
## may hold any texture.
func _reload(path: String, expected: Dictionary, record: Dictionary, input: Dictionary, textures: Dictionary) -> Dictionary:
	var loaded = ResourceLoader.load(path, "SpriteFrames", ResourceLoader.CACHE_MODE_IGNORE)
	if not (loaded is SpriteFrames):
		_fail("ResourceLoader could not load %s back as SpriteFrames" % path)
		return {}
	var animations := {}
	for name in loaded.get_animation_names():
		var count: int = loaded.get_frame_count(name)
		animations[String(name)] = count
	_errors.append_array(_conflicts(path, loaded, record, input))
	if animations != expected:
		_fail("%s loaded back with %s, built with %s" % [path, animations, expected])
	return {
		"resource": path,
		"uid": ResourceUID.id_to_text(ResourceLoader.get_resource_uid(path)),
		"animations": animations,
		"textures": textures,
	}


## Builds the TileSet: the existing one loaded, or a new one. Only the atlas source whose texture
## is the input's atlas changes: its texture, the grid's region size, margins and separation, and
## one tile per cell of the grid; a tile outside the grid is a conflict, and nothing is saved. When
## the input has `terrains`, the tiles that carry terrain data get it on the terrain set
## `_preset_terrain_set` picks, in the input's `terrainMode` (terrain 0 the lower, 1 the upper);
## without them terrain sets and terrain data are left alone. When the input has `labels`, or an
## earlier hand-off wrote labels into the TileSet, the TileSet also gets the custom data layers
## `kind`, `walkable` and `draw` (a developer's layer of that name and another type is a conflict) and, on a physics layer of the preset's own, one whole-cell polygon on each
## blocked tile; a tile the input does not label gets empty values and no polygon. Every other
## source, terrain set, layer and alternative tile stays as it was.
func _build_tile_set(input: Dictionary) -> Dictionary:
	var path := String(input["resource"])
	var texture_path := String(input["texture"])
	var grid: Dictionary = input["grid"]
	var cell := Vector2i(int(grid["cellWidth"]), int(grid["cellHeight"]))
	var margin := Vector2i(int(grid["margin"]), int(grid["margin"]))
	var spacing := Vector2i(int(grid["spacing"]), int(grid["spacing"]))
	var columns := int(grid["columns"])
	var rows := int(grid["rows"])
	var texture = ResourceLoader.load(texture_path, "Texture2D")
	if not (texture is Texture2D):
		_fail("%s did not load as a texture" % texture_path)
		return {}
	var size: Vector2 = texture.get_size()
	var sheet := 2 * margin + Vector2i(columns, rows) * cell + Vector2i(columns - 1, rows - 1) * spacing
	if Vector2i(size) != sheet:
		_fail(
			(
				"%s is %dx%d, not the %dx%d its grid of %d x %d cells of %dx%d gives"
				% [texture_path, size.x, size.y, sheet.x, sheet.y, columns, rows, cell.x, cell.y]
			)
		)
		return {}
	var wanted := {}
	for tile in input["tiles"]:
		wanted[Vector2i(int(tile["coords"][0]), int(tile["coords"][1]))] = tile
	var tile_set: TileSet
	var previous: ImageTexture
	if bool(input.get("existing", false)):
		# Loaded against the atlas it was saved with, Godot keeps every tile, even one the new
		# atlas has no room for; the new atlas takes its path back once the owned source is found.
		if input.has("previous"):
			var image := Image.load_from_file(String(input["previous"]))
			if image == null:
				_fail("%s did not load as an image" % input["previous"])
				return {}
			previous = ImageTexture.create_from_image(image)
			previous.take_over_path(texture_path)
		var existing = ResourceLoader.load(path, "TileSet")
		if not (existing is TileSet):
			_fail("ResourceLoader could not load the existing %s as a TileSet" % path)
			return {}
		tile_set = existing
	else:
		tile_set = TileSet.new()
		tile_set.tile_size = cell
	var source_id := _owned_source(tile_set, texture_path)
	texture.take_over_path(texture_path)
	for i in tile_set.get_source_count():
		var other = tile_set.get_source(tile_set.get_source_id(i))
		if other is TileSetAtlasSource and previous != null and other.texture == previous:
			other.texture = texture
	# Labels withdrawn since an earlier hand-off are cleared, not left for no one to confirm.
	var physics := -1
	if bool(input.get("labels", false)) or tile_set.has_meta(LABEL_META):
		var clashes := _label_layers(tile_set, path, source_id, texture_path)
		if not clashes.is_empty():
			_errors.append_array(clashes)
			return {"conflicts": Array(clashes)}
		physics = _preset_physics_layer(tile_set)
	var terrain_set := -1
	if input.has("terrains"):
		terrain_set = _preset_terrain_set(
			tile_set, source_id, input["terrains"], int(input["terrainMode"])
		)
	var source: TileSetAtlasSource
	if source_id == -1:
		source = TileSetAtlasSource.new()
	else:
		source = tile_set.get_source(source_id) as TileSetAtlasSource
		# The preset never removes a tile, so one outside the new grid refuses the hand-off, and it
		# changes the animation only of a tile the sheet declares animated.
		var conflicts := []
		for index in source.get_tiles_count():
			var coords := source.get_tile_id(index)
			if wanted.has(coords):
				if (
					not wanted[coords].has("animation")
					and source.get_tile_animation_frames_count(coords) > 1
				):
					conflicts.append(
						(
							"tile %d,%d of %s is animated, and the sheet declares it a plain tile"
							% [coords.x, coords.y, path]
						)
					)
				continue
			var owner := _frame_owner(wanted, coords)
			if owner != Vector2i(-1, -1):
				conflicts.append(
					(
						"tile %d,%d of %s is a frame of the animated tile at %d,%d"
						% [coords.x, coords.y, path, owner.x, owner.y]
					)
				)
			else:
				conflicts.append(
					(
						"tile %d,%d of %s lies outside the sheet's %d x %d cells"
						% [coords.x, coords.y, path, columns, rows]
					)
				)
		if not conflicts.is_empty():
			_errors.append_array(conflicts)
			return {"conflicts": conflicts}
	source.texture = texture
	source.margins = margin
	source.separation = spacing
	source.texture_region_size = cell
	if source_id == -1:
		source_id = tile_set.add_source(source)
	# An animated tile's frames count 1 first, so a cell its earlier animation held is free.
	for coords in wanted:
		if wanted[coords].has("animation") and source.has_tile(coords):
			source.set_tile_animation_frames_count(coords, 1)
	for coords in wanted:
		if not wanted[coords].has("animation"):
			continue
		var animation: Dictionary = wanted[coords]["animation"]
		if not source.has_tile(coords):
			source.create_tile(coords)
		source.set_tile_animation_columns(coords, int(animation["columns"]))
		source.set_tile_animation_separation(coords, Vector2i.ZERO)
		source.set_tile_animation_speed(coords, 1.0)
		source.set_tile_animation_frames_count(coords, int(animation["frames"]))
		for i in int(animation["frames"]):
			source.set_tile_animation_frame_duration(coords, i, float(animation["duration"]))
	for coords in wanted:
		var tile = wanted[coords]
		if not source.has_tile(coords):
			source.create_tile(coords)
		if physics != -1:
			_label_tile(source.get_tile_data(coords, 0), tile.get("label"), cell, physics)
		if terrain_set == -1 or not tile.has("terrain"):
			continue
		var data: TileData = source.get_tile_data(coords, 0)
		data.terrain_set = terrain_set
		data.terrain = int(tile["terrain"])
		for neighbour in tile["peering"]:
			data.set_terrain_peering_bit(NEIGHBOURS[neighbour], int(tile["peering"][neighbour]))
	if physics != -1:
		var blocked := []
		for coords in wanted:
			var label = wanted[coords].get("label")
			if label is Dictionary and not bool(label["walkable"]):
				blocked.append(coords)
		var record: Dictionary = tile_set.get_meta(LABEL_META).duplicate(true)
		record["blocked"][texture_path] = blocked
		tile_set.set_meta(LABEL_META, record)
	if not _errors.is_empty():
		return {}
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(path.get_base_dir()))
	var saved := ResourceSaver.save(tile_set, path)
	if saved != OK:
		_fail("ResourceSaver could not save %s: %s" % [path, error_string(saved)])
		return {}
	if not _keep_uid(path, input.get("uid")):
		return {}
	var mode := int(input.get("terrainMode", -1))
	return _reload_tile_set(path, texture_path, grid, wanted, terrain_set, mode, physics)


## Finds or adds the custom data layers `kind`, `walkable` and `draw`, and the preset's own physics
## layer: the one whose physics material carries the `LABEL_META` stamp, else one added after every
## other (layer 0 of a TileSet with none) and stamped, so it is found wherever Godot renumbers it and
## a developer's physics layers are never written. The TileSet's metadata records the custom data
## layers the preset added and, by the texture path of each source handed off into the TileSet, the
## tiles the earlier hand-offs blocked. Returns one conflict for each tile of the owned source whose
## polygons on the preset's layer are not what the preset wrote there, for a stamped layer gone
## while another layer still holds the preset's polygons on any recorded source (which a hand-off
## would otherwise leave behind), and for each of the three custom data layers a developer has under
## that name, or the preset's own one given another type.
func _label_layers(tile_set: TileSet, path: String, source_id: int, texture_path: String) -> PackedStringArray:
	var conflicts := PackedStringArray()
	var meta: Dictionary = tile_set.get_meta(LABEL_META, {"blocked": {}, "custom_data": []}).duplicate(true)
	var recorded: Dictionary = meta["blocked"]
	var physics := _preset_physics_layer(tile_set)
	if physics != -1:
		var blocked: Array = recorded.get(texture_path, [])
		var source: TileSetAtlasSource = null
		if source_id != -1:
			source = tile_set.get_source(source_id) as TileSetAtlasSource
		if source != null:
			for index in source.get_tiles_count():
				var coords := source.get_tile_id(index)
				if not _holds_preset(source.get_tile_data(coords, 0), physics, blocked.has(coords)):
					conflicts.append(
						(
							"tile %d,%d of %s has collision polygons on physics layer %d that the preset did not write"
							% [coords.x, coords.y, path, physics]
						)
					)
	else:
		for owned in recorded:
			# This sheet's texture has already taken over its path, so its source is found by id.
			var id := source_id if owned == texture_path else _owned_source(tile_set, owned)
			if id == -1 or recorded[owned].is_empty():
				continue
			var other := tile_set.get_source(id) as TileSetAtlasSource
			for layer in tile_set.get_physics_layers_count():
				if _layer_holds_preset(other, layer, recorded[owned]):
					conflicts.append(
						"physics layer %d of %s holds the preset's polygons, and its stamp is gone" % [layer, path]
					)
		physics = tile_set.get_physics_layers_count()
		tile_set.add_physics_layer()
		var stamp := PhysicsMaterial.new()
		stamp.set_meta(LABEL_META, true)
		tile_set.set_physics_layer_physics_material(physics, stamp)
		meta["blocked"] = {}
	var added: Array = meta["custom_data"]
	for name in LABEL_LAYERS:
		var index := tile_set.get_custom_data_layer_by_name(name)
		if index == -1:
			index = tile_set.get_custom_data_layers_count()
			tile_set.add_custom_data_layer()
			tile_set.set_custom_data_layer_name(index, name)
			tile_set.set_custom_data_layer_type(index, LABEL_LAYERS[name])
			added.append(name)
		elif not added.has(name):
			conflicts.append('custom data layer "%s" of %s is not one the preset added' % [name, path])
		elif tile_set.get_custom_data_layer_type(index) != LABEL_LAYERS[name]:
			conflicts.append(
				(
					'custom data layer "%s" is type %d in %s, the preset needs %d'
					% [name, tile_set.get_custom_data_layer_type(index), path, LABEL_LAYERS[name]]
				)
			)
	tile_set.set_meta(LABEL_META, meta)
	return conflicts


## The physics layer whose material carries the preset's stamp, else -1.
func _preset_physics_layer(tile_set: TileSet) -> int:
	for layer in tile_set.get_physics_layers_count():
		var material := tile_set.get_physics_layer_physics_material(layer)
		if material != null and material.has_meta(LABEL_META):
			return layer
	return -1


## The polygon that blocks a whole cell, around the tile's origin at the cell's centre.
func _cell_polygon(cell: Vector2i) -> PackedVector2Array:
	var half := Vector2(cell) / 2.0
	return PackedVector2Array(
		[Vector2(-half.x, -half.y), Vector2(half.x, -half.y), Vector2(half.x, half.y), Vector2(-half.x, half.y)]
	)


## Whether `points` is a polygon `_cell_polygon` writes, for a cell of any size.
func _cell_shaped(points: PackedVector2Array) -> bool:
	return points.size() == 4 and points == _cell_polygon(Vector2i((points[2] - points[0]).round()))


## Whether `data` has on `layer` what `_label_tile` writes: one whole-cell polygon when `blocked`,
## else none.
func _holds_preset(data: TileData, layer: int, blocked: bool) -> bool:
	var count := data.get_collision_polygons_count(layer)
	if not blocked:
		return count == 0
	return count == 1 and _cell_shaped(data.get_collision_polygon_points(layer, 0))


## Whether every tile of `source` holds on `layer` what the preset wrote, `blocked` its blocked tiles.
func _layer_holds_preset(source: TileSetAtlasSource, layer: int, blocked: Array) -> bool:
	for index in source.get_tiles_count():
		var coords := source.get_tile_id(index)
		if not _holds_preset(source.get_tile_data(coords, 0), layer, blocked.has(coords)):
			return false
	return true


## Writes a tile's label: its custom data (an unlabelled tile gets "", false, "") and, on the
## preset's physics layer, no polygon, or for a blocked tile the one whole-cell polygon.
func _label_tile(data: TileData, label, cell: Vector2i, physics: int) -> void:
	var has_label: bool = label is Dictionary
	data.set_custom_data("kind", String(label["kind"]) if has_label else "")
	data.set_custom_data("walkable", bool(label["walkable"]) if has_label else false)
	data.set_custom_data("draw", String(label["draw"]) if has_label else "")
	data.set_collision_polygons_count(physics, 0)
	if has_label and not bool(label["walkable"]):
		data.add_collision_polygon(physics)
		data.set_collision_polygon_points(physics, 0, _cell_polygon(cell))


## Fails naming the tile when its custom data or its polygons on the preset's physics layer are not
## what `_label_tile` wrote.
func _check_label(path: String, data: TileData, coords: Vector2i, label, cell: Vector2i, physics: int) -> void:
	var has_label: bool = label is Dictionary
	var kind := String(label["kind"]) if has_label else ""
	var walkable := bool(label["walkable"]) if has_label else false
	var draw := String(label["draw"]) if has_label else ""
	if (
		String(data.get_custom_data("kind")) != kind
		or bool(data.get_custom_data("walkable")) != walkable
		or String(data.get_custom_data("draw")) != draw
	):
		_fail(
			(
				"tile %s of %s loaded back with custom data %s, %s, %s; the label gives %s, %s, %s"
				% [
					coords,
					path,
					data.get_custom_data("kind"),
					data.get_custom_data("walkable"),
					data.get_custom_data("draw"),
					kind,
					walkable,
					draw
				]
			)
		)
	var blocked := has_label and not walkable
	var count := data.get_collision_polygons_count(physics)
	if count != (1 if blocked else 0):
		_fail(
			"tile %s of %s loaded back with %d collision polygons; the label gives %d" % [coords, path, count, 1 if blocked else 0]
		)
	elif blocked and data.get_collision_polygon_points(physics, 0) != _cell_polygon(cell):
		_fail(
			(
				"tile %s of %s loaded back with the collision polygon %s, not its whole cell"
				% [coords, path, data.get_collision_polygon_points(physics, 0)]
			)
		)


## The coords of the wanted animated tile whose later frame lies on `coords`, else (-1, -1).
func _frame_owner(wanted: Dictionary, coords: Vector2i) -> Vector2i:
	for base in wanted:
		var animation = wanted[base].get("animation")
		if animation == null:
			continue
		var width: int = int(animation["columns"])
		if width == 0:
			width = int(animation["frames"])
		var offset := Vector2i(coords.x - base.x, coords.y - base.y)
		var frame: int = offset.y * width + offset.x
		if (
			offset.x >= 0
			and offset.x < width
			and frame > 0
			and frame < int(animation["frames"])
		):
			return base
	return Vector2i(-1, -1)


## The terrain set the preset's tiles use, terrain 0 the lower and 1 the upper: the set in `mode`
## the owned source's tile 0 already uses (an earlier hand-off's), else a set in `mode`
## whose terrains 0 and 1 are named after the lower and upper terrains, else a new set of the
## preset's own added after every other. A developer's terrain sets are never changed or reused
## for unrelated terrains, and a new TileSet's set is set 0.
func _preset_terrain_set(
	tile_set: TileSet, source_id: int, terrains: Dictionary, mode: int
) -> int:
	var lower := String(terrains["lower"])
	var upper := String(terrains["upper"])
	if source_id != -1:
		var source := tile_set.get_source(source_id) as TileSetAtlasSource
		if source.has_tile(Vector2i(0, 0)):
			var used := source.get_tile_data(Vector2i(0, 0), 0).terrain_set
			if _terrain_set_of(tile_set, used, mode):
				return used
	for index in tile_set.get_terrain_sets_count():
		if (
			_terrain_set_of(tile_set, index, mode)
			and tile_set.get_terrain_name(index, 0) == lower
			and tile_set.get_terrain_name(index, 1) == upper
		):
			return index
	var added := tile_set.get_terrain_sets_count()
	tile_set.add_terrain_set()
	tile_set.set_terrain_set_mode(added, mode as TileSet.TerrainMode)
	tile_set.add_terrain(added)
	tile_set.set_terrain_name(added, 0, lower)
	tile_set.set_terrain_color(added, 0, Color(0.55, 0.4, 0.25))
	tile_set.add_terrain(added)
	tile_set.set_terrain_name(added, 1, upper)
	tile_set.set_terrain_color(added, 1, Color(0.35, 0.6, 0.3))
	return added


## Whether terrain set `index` exists, is in `mode` (a `TileSet.TerrainMode`) and has at least two terrains.
func _terrain_set_of(tile_set: TileSet, index: int, mode: int) -> bool:
	return (
		index >= 0
		and index < tile_set.get_terrain_sets_count()
		and tile_set.get_terrain_set_mode(index) == mode
		and tile_set.get_terrains_count(index) >= 2
	)


## The id of the atlas source whose texture is `texture_path`, or -1.
func _owned_source(tile_set: TileSet, texture_path: String) -> int:
	for i in tile_set.get_source_count():
		var id := tile_set.get_source_id(i)
		var source = tile_set.get_source(id)
		if (
			source is TileSetAtlasSource
			and source.texture != null
			and source.texture.resource_path == texture_path
		):
			return id
	return -1


## Puts the target's UID back on the saved resource, when it had one.
func _keep_uid(path: String, uid) -> bool:
	if not (uid is String) or uid == "":
		return true
	var id := ResourceUID.text_to_id(uid)
	if id == ResourceUID.INVALID_ID:
		_fail("the resource's UID %s is not a UID" % uid)
		return false
	var kept := ResourceSaver.set_uid(path, id)
	if kept != OK:
		_fail("ResourceSaver could not keep the UID %s on %s: %s" % [uid, path, error_string(kept)])
		return false
	return true


## The hand-off check: reloads the saved TileSet from disk and reads back the atlas source's region
## size, margins and separation and that every input tile exists with its frames and frame time.
## The terrain data of each input tile that has some (its terrain set, centre terrain and every
## listed peering bit) is also read back against the input, as is the terrain set's mode.
func _reload_tile_set(
	path: String,
	texture_path: String,
	grid: Dictionary,
	wanted: Dictionary,
	terrain_set: int,
	mode: int,
	physics: int
) -> Dictionary:
	var loaded = ResourceLoader.load(path, "TileSet", ResourceLoader.CACHE_MODE_IGNORE)
	if not (loaded is TileSet):
		_fail("ResourceLoader could not load %s back as a TileSet" % path)
		return {}
	var source_id := _owned_source(loaded, texture_path)
	if source_id == -1:
		_fail("%s loaded back with no atlas source of %s" % [path, texture_path])
		return {}
	var source := loaded.get_source(source_id) as TileSetAtlasSource
	var cell := Vector2i(int(grid["cellWidth"]), int(grid["cellHeight"]))
	var margin := Vector2i(int(grid["margin"]), int(grid["margin"]))
	var spacing := Vector2i(int(grid["spacing"]), int(grid["spacing"]))
	if source.texture_region_size != cell:
		_fail(
			(
				"%s's atlas source loaded back with region size %s, not %s"
				% [path, source.texture_region_size, cell]
			)
		)
	if source.margins != margin:
		_fail("%s's atlas source loaded back with margins %s, not %s" % [path, source.margins, margin])
	if source.separation != spacing:
		_fail(
			"%s's atlas source loaded back with separation %s, not %s" % [path, source.separation, spacing]
		)
	var tiles := 0
	for coords in wanted:
		if not source.has_tile(coords):
			_fail("%s loaded back without the tile at %s" % [path, coords])
			continue
		tiles += 1
		if physics != -1:
			_check_label(path, source.get_tile_data(coords, 0), coords, wanted[coords].get("label"), cell, physics)
		var animation: Dictionary = wanted[coords].get("animation", {"frames": 1})
		var count := source.get_tile_animation_frames_count(coords)
		if count != int(animation["frames"]):
			_fail("%s loaded back the tile at %s with %d frames, not %d" % [path, coords, count, int(animation["frames"])])
			continue
		if not animation.has("duration"):
			continue
		if source.get_tile_animation_columns(coords) != int(animation["columns"]):
			_fail("%s loaded back the tile at %s with %d animation columns, not %d" % [path, coords, source.get_tile_animation_columns(coords), int(animation["columns"])])
		for i in count:
			var duration := source.get_tile_animation_frame_duration(coords, i)
			if not is_equal_approx(duration, float(animation["duration"])):
				_fail("%s loaded back frame %d of the tile at %s with duration %s, not %s" % [path, i, coords, duration, animation["duration"]])
	if terrain_set != -1:
		if not _terrain_set_of(loaded, terrain_set, mode):
			_fail(
				(
					"%s's terrain set %d loaded back not in terrain mode %d with two terrains"
					% [path, terrain_set, mode]
				)
			)
		for coords in wanted:
			var tile = wanted[coords]
			if not tile.has("terrain") or not source.has_tile(coords):
				continue
			var data: TileData = source.get_tile_data(coords, 0)
			var centre := int(tile["terrain"])
			if data.terrain_set != terrain_set or data.terrain != centre:
				_fail(
					(
						"tile %d,%d of %s loaded back with terrain set %d, terrain %d; the input gives %d, %d"
						% [coords.x, coords.y, path, data.terrain_set, data.terrain, terrain_set, centre]
					)
				)
			for neighbour in tile["peering"]:
				var want := int(tile["peering"][neighbour])
				var got := data.get_terrain_peering_bit(NEIGHBOURS[neighbour])
				if got != want:
					_fail(
						(
							"tile %d,%d of %s loaded back with its %s peering bit %d; the input gives %d"
							% [coords.x, coords.y, path, neighbour, got, want]
						)
					)
	var built := {
		"resource": path,
		"uid": ResourceUID.id_to_text(ResourceLoader.get_resource_uid(path)),
		"source": source_id,
		"tiles": tiles,
	}
	if terrain_set != -1:
		built["terrainSet"] = terrain_set
	return built


## Imports a glTF scene (godot:gltf): a fresh source's import options go into its `.import` and
## it is reimported; then the imported scene is loaded, instantiated and checked against what the
## asset declares (every animation by name, a Skeleton3D of the joint count, no more meshes).
func _import_gltf(input: Dictionary) -> Dictionary:
	var path := String(input["scene"])
	var options: Dictionary = input.get("options", {})
	if bool(input.get("fresh", false)):
		await _apply_import_options([path], options)
		if not _errors.is_empty():
			return {}
	var declared := _declared(path, input.get("declared", {}))
	if not _errors.is_empty():
		return {}
	var packed = ResourceLoader.load(path, "PackedScene", ResourceLoader.CACHE_MODE_IGNORE)
	if not (packed is PackedScene):
		_fail("%s did not load as a scene" % path)
		return {}
	var scene: Node = packed.instantiate()
	if scene == null:
		_fail("%s did not instantiate" % path)
		return {}
	var animations: Array = []
	var skeletons: Array = []
	var meshes := 0
	var nodes: Array[Node] = [scene]
	while not nodes.is_empty():
		var node: Node = nodes.pop_back()
		if node is AnimationPlayer:
			for name in node.get_animation_list():
				animations.append(String(name))
		elif node is Skeleton3D:
			skeletons.append(node.get_bone_count())
		elif node is MeshInstance3D:
			meshes += 1
		nodes.append_array(node.get_children(true))
	scene.free()
	for name in declared["animations"]:
		if not animations.has(name):
			_fail("%s imported without the animation %s (it has %s)" % [path, name, animations])
	# An unskinned scene declares no joints and needs no Skeleton3D.
	if int(declared["joints"]) > 0 and not skeletons.has(declared["joints"]):
		_fail(
			(
				"%s imported without a Skeleton3D of %d joints (its skeletons have %s bones)"
				% [path, declared["joints"], skeletons]
			)
		)
	if meshes > int(declared["meshes"]):
		_fail(
			(
				"%s imported with %d meshes, more than the %d it declares"
				% [path, meshes, declared["meshes"]]
			)
		)
	return {
		"resource": path,
		"uid": ResourceUID.id_to_text(ResourceLoader.get_resource_uid(path)),
		"declared": declared,
		"imported": {"animations": animations, "skeletons": skeletons, "meshes": meshes},
	}


## Applies import options to the `.import` of each path (a fresh source): they are written into
## its `[params]`, all the paths are reimported at once, and each value is read back. Nothing
## happens without options or paths. An existing `.import` is never a path here.
func _apply_import_options(paths: Array, options: Dictionary) -> void:
	if paths.is_empty() or options.is_empty():
		return
	for path in paths:
		var config := ConfigFile.new()
		var loaded := config.load(String(path) + ".import")
		if loaded != OK:
			_fail("cannot read %s.import: %s" % [path, error_string(loaded)])
			return
		for key in options:
			config.set_value("params", String(key), _option_value(options[key]))
		var saved := config.save(String(path) + ".import")
		if saved != OK:
			_fail("cannot write %s.import: %s" % [path, error_string(saved)])
			return
	EditorInterface.get_resource_filesystem().reimport_files(PackedStringArray(paths))
	await get_tree().process_frame
	for path in paths:
		var params := ConfigFile.new()
		params.load(String(path) + ".import")
		for key in options:
			var got = params.get_value("params", String(key), null)
			if got != _option_value(options[key]):
				_fail(
					(
						"%s.import holds %s = %s after the reimport, not %s"
						% [path, key, var_to_str(got), var_to_str(_option_value(options[key]))]
					)
				)


## An import option's value from the input's JSON: a whole number is an int, as Godot's own.
func _option_value(value):
	if typeof(value) == TYPE_FLOAT and value == floor(value):
		return int(value)
	return value


## What the asset declares: each fact the input gives, else the file's own, read through
## GLTFDocument: its animation names, the unique joints over every skin, and the nodes with a
## mesh reachable from its scene's roots.
func _declared(path: String, given: Dictionary) -> Dictionary:
	var declared := {}
	var state := GLTFState.new()
	var parsed := GLTFDocument.new().append_from_file(path, state)
	if parsed != OK:
		_fail("GLTFDocument could not read %s: %s" % [path, error_string(parsed)])
		return {}
	if given.has("animations"):
		declared["animations"] = given["animations"].map(func(n): return String(n))
	else:
		declared["animations"] = state.get_animations().map(func(a): return String(a.original_name))
	if given.has("joints"):
		declared["joints"] = int(given["joints"])
	else:
		var joints := {}
		for skin in state.get_skins():
			for joint in skin.joints_original:
				joints[joint] = true
		declared["joints"] = joints.size()
	if given.has("meshes"):
		declared["meshes"] = int(given["meshes"])
	else:
		var gltf_nodes := state.get_nodes()
		var meshes := 0
		var pending: Array = Array(state.root_nodes)
		while not pending.is_empty():
			var node: GLTFNode = gltf_nodes[int(pending.pop_back())]
			if node.mesh >= 0:
				meshes += 1
			pending.append_array(Array(node.children))
		declared["meshes"] = meshes
	return declared


## Builds what `godot:audio` asks for: the imported stream's loop points and tempo are read back
## and must equal the version's (an Ogg whose `.import` came from the target is only reported: the
## preset's check judges it), then the variant set's AudioStreamRandomizer, if the input has one.
func _build_audio(input: Dictionary) -> Dictionary:
	var path := String(input["stream"])
	var stream = ResourceLoader.load(path, "AudioStream")
	if not (stream is AudioStream):
		_fail("%s did not load as an audio stream" % path)
		return {}
	var report_only: bool = String(input["format"]) == "ogg" and input.get("fresh", []).is_empty()
	var read := _read_stream(path, stream, String(input["format"]), input.get("expected", {}), report_only)
	if not _errors.is_empty():
		return {}
	var result := {"resource": path, "stream": read}
	if input.has("randomizer"):
		var built := _build_randomizer(path, stream, input["randomizer"])
		if not _errors.is_empty():
			return {}
		result["resource"] = built["resource"]
		result["uid"] = built["uid"]
		result["streams"] = built["streams"]
	if input.has("layers"):
		var layered := _build_layers(input["layers"])
		if not _errors.is_empty():
			return {}
		result["resource"] = layered["resource"]
		result["uid"] = layered["uid"]
		result["layerStreams"] = layered["streams"]
	return result


## The loop points and tempo the imported stream holds, failing for each that differs from
## `expected` unless `report_only`. A WAV's are `loop_mode`, `loop_begin` and `loop_end`; an
## Ogg's `loop`, `loop_offset` and, when the version has a tempo, `bpm`, `beat_count` and
## `bar_beats`.
func _read_stream(
	path: String, stream: AudioStream, format: String, expected: Dictionary, report_only: bool
) -> Dictionary:
	var loop = expected.get("loop")
	var tempo = expected.get("tempo")
	var read := {}
	if format == "wav":
		if not (stream is AudioStreamWAV):
			_fail("%s imported as %s, not an AudioStreamWAV" % [path, stream.get_class()])
			return read
		read["loopMode"] = stream.loop_mode
		read["loopBegin"] = stream.loop_begin
		read["loopEnd"] = stream.loop_end
		if loop == null:
			if stream.loop_mode != AudioStreamWAV.LOOP_DISABLED:
				_fail("%s imported with loop_mode %d, the version does not loop" % [path, stream.loop_mode])
		else:
			if stream.loop_mode != AudioStreamWAV.LOOP_FORWARD:
				_fail("%s imported with loop_mode %d, the version loops forward" % [path, stream.loop_mode])
			if stream.loop_begin != int(loop["begin"]):
				_fail("%s imported with loop_begin %d, the version has %d" % [path, stream.loop_begin, int(loop["begin"])])
			if stream.loop_end != int(loop["end"]):
				_fail("%s imported with loop_end %d, the version has %d" % [path, stream.loop_end, int(loop["end"])])
		return read
	if not (stream is AudioStreamOggVorbis):
		_fail("%s imported as %s, not an AudioStreamOggVorbis" % [path, stream.get_class()])
		return read
	read["loop"] = stream.loop
	read["loopOffset"] = stream.loop_offset
	read["bpm"] = stream.bpm
	read["beatCount"] = stream.beat_count
	read["barBeats"] = stream.bar_beats
	if report_only:
		return read
	if stream.loop != (loop != null):
		_fail("%s imported with loop %s, the version has %s" % [path, stream.loop, loop != null])
	if loop != null and not is_zero_approx(stream.loop_offset):
		_fail("%s imported with loop_offset %s, the version has 0" % [path, _number(stream.loop_offset)])
	if tempo != null:
		if not is_equal_approx(stream.bpm, float(tempo["bpm"])):
			_fail("%s imported with bpm %s, the version has %s" % [path, _number(stream.bpm), _number(float(tempo["bpm"]))])
		if stream.beat_count != int(tempo["beatCount"]):
			_fail("%s imported with beat_count %d, the version has %d" % [path, stream.beat_count, int(tempo["beatCount"])])
		if not is_equal_approx(float(stream.bar_beats), float(tempo["barBeats"])):
			_fail("%s imported with bar_beats %d, the version has %d" % [path, stream.bar_beats, int(tempo["barBeats"])])
	return read


## Builds the variant set's AudioStreamRandomizer: the existing one loaded, or a new one. This
## hand-off's stream replaces the entry with its path, or is added with weight 1; every entry keeps
## its weight and the entries are ordered by path. It is saved keeping the target's UID, reloaded,
## and must hold this stream.
func _build_randomizer(stream_path: String, stream: AudioStream, spec: Dictionary) -> Dictionary:
	var path := String(spec["resource"])
	var randomizer: AudioStreamRandomizer
	if bool(spec.get("existing", false)):
		var existing = ResourceLoader.load(path, "AudioStreamRandomizer", ResourceLoader.CACHE_MODE_IGNORE)
		if not (existing is AudioStreamRandomizer):
			_fail("ResourceLoader could not load the existing %s as an AudioStreamRandomizer" % path)
			return {}
		randomizer = existing
	else:
		randomizer = AudioStreamRandomizer.new()
	var entries := []
	var found := false
	for i in randomizer.streams_count:
		var member = randomizer.get_stream(i)
		var weight := randomizer.get_stream_probability_weight(i)
		if member != null and member.resource_path == stream_path:
			member = stream
			found = true
		entries.append({"path": "" if member == null else String(member.resource_path), "stream": member, "weight": weight})
	if not found:
		entries.append({"path": stream_path, "stream": stream, "weight": 1.0})
	entries.sort_custom(func(a, b): return String(a["path"]) < String(b["path"]))
	while randomizer.streams_count > 0:
		randomizer.remove_stream(randomizer.streams_count - 1)
	for i in entries.size():
		randomizer.add_stream(i, entries[i]["stream"], float(entries[i]["weight"]))
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(path.get_base_dir()))
	var saved := ResourceSaver.save(randomizer, path)
	if saved != OK:
		_fail("ResourceSaver could not save %s: %s" % [path, error_string(saved)])
		return {}
	if not _keep_uid(path, spec.get("uid")):
		return {}
	var loaded = ResourceLoader.load(path, "AudioStreamRandomizer", ResourceLoader.CACHE_MODE_IGNORE)
	if not (loaded is AudioStreamRandomizer):
		_fail("ResourceLoader could not load %s back as an AudioStreamRandomizer" % path)
		return {}
	var streams := []
	for i in loaded.streams_count:
		var member = loaded.get_stream(i)
		streams.append("" if member == null else String(member.resource_path))
	if not streams.has(stream_path):
		_fail("%s loaded back without %s (it has %s)" % [path, stream_path, streams])
	if streams.size() != entries.size():
		_fail("%s loaded back with %d streams, built with %d" % [path, streams.size(), entries.size()])
	return {
		"resource": path,
		"uid": ResourceUID.id_to_text(ResourceLoader.get_resource_uid(path)),
		"streams": streams,
	}


## Builds a layer set's AudioStreamSynchronized: every member's stream, in order, at 0 dB, saved
## keeping the target's UID and reloaded, and must hold the same streams in the same order.
func _build_layers(spec: Dictionary) -> Dictionary:
	var path := String(spec["resource"])
	var paths: Array = spec["streams"]
	var synced := AudioStreamSynchronized.new()
	synced.stream_count = paths.size()
	for i in paths.size():
		var member = ResourceLoader.load(String(paths[i]), "AudioStream")
		if not (member is AudioStream):
			_fail("%s did not load as an audio stream" % paths[i])
			return {}
		synced.set_sync_stream(i, member)
		synced.set_sync_stream_volume(i, 0.0)
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(path.get_base_dir()))
	var saved := ResourceSaver.save(synced, path)
	if saved != OK:
		_fail("ResourceSaver could not save %s: %s" % [path, error_string(saved)])
		return {}
	if not _keep_uid(path, spec.get("uid")):
		return {}
	var loaded = ResourceLoader.load(path, "AudioStreamSynchronized", ResourceLoader.CACHE_MODE_IGNORE)
	if not (loaded is AudioStreamSynchronized):
		_fail("ResourceLoader could not load %s back as an AudioStreamSynchronized" % path)
		return {}
	var streams := []
	for i in loaded.stream_count:
		var member = loaded.get_sync_stream(i)
		streams.append("" if member == null else String(member.resource_path))
	if streams != paths:
		_fail("%s loaded back with the streams %s, built with %s" % [path, streams, paths])
	return {
		"resource": path,
		"uid": ResourceUID.id_to_text(ResourceLoader.get_resource_uid(path)),
		"streams": streams,
	}
