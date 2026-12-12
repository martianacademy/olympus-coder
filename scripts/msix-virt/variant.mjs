// Rewrites build/appxmanifest.xml and package.json build.appx for one MSIX virtualization variant (CI experiment,
// .github/workflows/msix-virt.yml). Run from the repo root: node scripts/msix-virt/variant.mjs <current|default|flexible>
//   current  = what was submitted: file-system and registry write virtualization both disabled + unvirtualizedResources
//   default  = Windows' default (both virtualized), no unvirtualizedResources capability
//   flexible = virtualized except chosen folders/keys (flexible virtualization), still needs unvirtualizedResources
import { readFileSync, writeFileSync } from 'node:fs';

const variant = process.argv[2];
const MANIFEST = 'build/appxmanifest.xml';
let xml = readFileSync(MANIFEST, 'utf8');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

const block =
  /\s*<desktop6:FileSystemWriteVirtualization>disabled<\/desktop6:FileSystemWriteVirtualization>\s*<desktop6:RegistryWriteVirtualization>disabled<\/desktop6:RegistryWriteVirtualization>/;
if (!block.test(xml)) throw new Error(`desktop6 block not found in ${MANIFEST}`);

if (variant === 'current') {
  // unchanged
} else if (variant === 'default') {
  xml = xml.replace(block, '');
  pkg.build.appx.capabilities = pkg.build.appx.capabilities.filter((c) => c !== 'unvirtualizedResources');
} else if (variant === 'flexible') {
  xml = xml.replace(
    block,
    `
    <virtualization:FileSystemWriteVirtualization>
      <virtualization:ExcludedDirectories>
        <virtualization:ExcludedDirectory>$(KnownFolder:RoamingAppData)\\npm</virtualization:ExcludedDirectory>
      </virtualization:ExcludedDirectories>
    </virtualization:FileSystemWriteVirtualization>
    <virtualization:RegistryWriteVirtualization>
      <virtualization:ExcludedKeys>
        <virtualization:ExcludedKey>HKEY_CURRENT_USER\\Environment</virtualization:ExcludedKey>
      </virtualization:ExcludedKeys>
    </virtualization:RegistryWriteVirtualization>`,
  );
  const ns = 'IgnorableNamespaces="desktop6"';
  if (!xml.includes(ns)) throw new Error(`${ns} not found in ${MANIFEST}`);
  xml = xml.replace(ns, 'xmlns:virtualization="http://schemas.microsoft.com/appx/manifest/virtualization/windows10"\n   IgnorableNamespaces="desktop6 virtualization"');
} else {
  throw new Error(`unknown variant: ${variant}`);
}

writeFileSync(MANIFEST, xml);
writeFileSync('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
console.log(`variant: ${variant}`);
console.log(xml.match(/<Properties>[\s\S]*?<\/Properties>/)[0]);
console.log(`capabilities: ${pkg.build.appx.capabilities.join(', ')}`);
