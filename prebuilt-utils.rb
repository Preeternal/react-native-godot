require "json"
require "fileutils"
require "open3"

def ios_prebuilt_selection
  # Load package.json (assumes this file lives in the same directory as the podspec)
  package_path = File.join(__dir__, "package.json")
  unless File.file?(package_path)
    raise "Unable to locate package.json at #{package_path}"
  end

  app_root = if defined?(Pod::Config)
    Pod::Config.instance.installation_root.to_s
  else
    Dir.pwd
  end
  node = ENV.fetch("NODE_BINARY", "node")
  output, error, status = Open3.capture3(
    node, File.join(__dir__, "scripts/prebuilt-config.js"),
    "--app-root", app_root, "--platform", "ios"
  )
  raise "[RTNGodot] Unable to select LibGodot: #{error}" unless status.success?
  JSON.parse(output)
end

def prebuilt_path(lib_name, selection = ios_prebuilt_selection)
  entry = selection["prebuiltFiles"]&.find { |e| e["name"] == lib_name }

  unless entry
    raise "Prebuilt entry not found for library '#{lib_name}'. Ensure it exists in package.json."
  end

  # Build the relative path: <destination_base_dir>/<name>/<version>
  File.join(entry["destination_base_dir"], lib_name, entry["version"])
end
