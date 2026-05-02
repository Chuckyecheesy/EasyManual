import { Platform, Image, PixelRatio } from 'react-native';
import { getAssetByID } from '@react-native/assets-registry/registry';
import { registerRootComponent } from 'expo';

import App from './App';

/**
 * react-native-web's `Image` has no `resolveAssetSource`, but libraries like `react-native-svg`
 * (used by lucide-react-native) call `Image.resolveAssetSource({ uri })` or pass numeric `require()` ids.
 * Match RN behavior: https://github.com/facebook/react-native/blob/main/packages/react-native/Libraries/Image/resolveAssetSource.js
 */
if (Platform.OS === 'web' && typeof Image.resolveAssetSource !== 'function') {
  function pickScale(scales, deviceScale) {
    for (let i = 0; i < scales.length; i++) {
      if (scales[i] >= deviceScale) {
        return scales[i];
      }
    }
    return scales[scales.length - 1] || 1;
  }

  function resolveAssetSource(source) {
    if (source == null || typeof source === 'object') {
      return source;
    }
    if (typeof source === 'number') {
      const asset = getAssetByID(source);
      if (asset == null) {
        return null;
      }
      let scale = asset.scales[0];
      if (asset.scales.length > 1) {
        const preferredScale = PixelRatio.get();
        scale = asset.scales.reduce((prev, curr) =>
          Math.abs(curr - preferredScale) < Math.abs(prev - preferredScale) ? curr : prev,
        );
      }
      const scaleSuffix = scale !== 1 ? `@${scale}x` : '';
      const uri = `${asset.httpServerLocation}/${asset.name}${scaleSuffix}.${asset.type}`;
      return {
        uri,
        width: asset.width,
        height: asset.height,
        scale,
      };
    }
    if (typeof source === 'string') {
      return { uri: source };
    }
    return null;
  }

  resolveAssetSource.pickScale = pickScale;
  resolveAssetSource.setCustomSourceTransformer = function setCustomSourceTransformer() {};
  resolveAssetSource.addCustomSourceTransformer = function addCustomSourceTransformer() {};

  Image.resolveAssetSource = resolveAssetSource;
}

registerRootComponent(App);
