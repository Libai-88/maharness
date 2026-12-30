import ClaudeImportCard from './ClaudeImportCard';
import PluginBlueprint from './PluginBlueprint';
import PluginPackageInstall from './PluginPackageInstall';

export default function PluginOpenEcosystemSection() {
  return (
    <div className="space-y-4">
      <PluginPackageInstall />
      <ClaudeImportCard />
      <PluginBlueprint />
    </div>
  );
}
