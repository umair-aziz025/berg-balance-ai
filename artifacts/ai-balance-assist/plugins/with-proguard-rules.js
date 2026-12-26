const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');

const PROGUARD_MARKER = '# AI Balance Assist R8 keep rules';
const PROGUARD_RULES = `
${PROGUARD_MARKER}
# Preserve expo-gl GLContext methods invoked via JNI reflection (e.g. flush())
-keep class expo.modules.gl.** { *; }
-keepclassmembers class expo.modules.gl.** { *; }
# Preserve react-native-fs native bridge for bundleResourceIO in release builds
-keep class com.rnfs.** { *; }
`;

function withProguardRules(config) {
  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const proguardPath = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro',
      );
      let current = '';
      if (fs.existsSync(proguardPath)) {
        current = fs.readFileSync(proguardPath, 'utf8');
      }
      if (!current.includes(PROGUARD_MARKER)) {
        fs.writeFileSync(proguardPath, `${current.trimEnd()}\n${PROGUARD_RULES}`, 'utf8');
      }
      return modConfig;
    },
  ]);
}

module.exports = withProguardRules;
