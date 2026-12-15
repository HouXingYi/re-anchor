import { readFileSync, writeFileSync } from 'node:fs'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'

// Replace the copied application's resources only. The installed Electron runtime stays intact.
export function buildWindowsExecutable(source, destination, iconPath, version) {
  const image = NtExecutable.from(readFileSync(source), { ignoreCert: true })
  const resources = NtExecutableResource.from(image)
  const { entries } = resources
  const icons = Data.IconFile.from(readFileSync(iconPath)).icons.map(({ data }) => data)
  const groups = Resource.IconGroupEntry.fromEntries(entries)
  if (!icons.length || !groups.length) throw Error('找不到应用图标或 Electron 图标资源')
  for (const { id, lang } of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(entries, id, lang, icons)
  }
  for (const details of Resource.VersionInfo.fromEntries(entries)) {
    for (const locale of details.getAllLanguagesForStringValues()) {
      details.setStringValues(locale, {
        FileDescription: 'Re:Anchor',
        OriginalFilename: 'ReAnchor.exe',
        ProductName: 'Re:Anchor',
        InternalName: 'ReAnchor',
        ProductVersion: version,
        CompanyName: 'Re:Anchor',
      })
    }
    details.outputToResourceEntries(entries)
  }
  resources.outputResource(image)
  writeFileSync(destination, Buffer.from(image.generate()))
}
