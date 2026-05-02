import React, { useState, useEffect, useRef } from 'react';
import { 
  StyleSheet, 
  Text, 
  View, 
  ScrollView, 
  Image, 
  TouchableOpacity, 
  Dimensions, 
  SafeAreaView,
  ActivityIndicator,
  Alert,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Modal,
  Animated,
  Easing,
  useWindowDimensions,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Asset } from 'expo-asset';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system';
import { Rocket, Trash2, Globe, Sparkles, HelpCircle, AlertTriangle, Camera, Image as ImageIcon } from 'lucide-react-native';
import { backboardService } from './src/services/backboard';
import { CONFIG } from './src/config';

const { width } = Dimensions.get('window');
/** Web: static files from `/public` — avoids `require()` + asset registry / `Image.resolveAssetSource` (not on RN-web). */
const STEP1_WEB = '/step1stuck.jpeg';
const STEP2_WEB = '/step2.jpeg';
const STEP1_NATIVE = require('./step1stuck.jpeg');
const STEP2_NATIVE = require('./step2.jpeg');

function formatMissionError(error) {
  const raw = error?.message || String(error);
  const networkish =
    raw === 'Network Error' ||
    error?.code === 'ERR_NETWORK' ||
    /Failed to fetch|NetworkError|Load failed|ECONNREFUSED|ERR_CONNECTION_REFUSED/i.test(raw);
  if (networkish) {
    return `Cannot reach the Backboard proxy (${CONFIG.BACKBOARD_PROXY_URL}). In another terminal run: npm run proxy`;
  }
  return raw;
}

const LANGUAGES = [
  { label: 'English', value: 'English' },
  { label: 'Español', value: 'Spanish' },
  { label: 'Français', value: 'French' },
  { label: '日本語', value: 'Japanese' },
];

/** Sunday-comic style: two panels left → right (stuck, then fix). Taller stage so art isn’t a postage stamp. */
function ComicStripPair({ stuckUri, unstuckUri, fallbackUri, caption, panelDialogues }) {
  const { width: winW, height: winH } = useWindowDimensions();
  const margin = 20;
  const stripW = Math.max(300, winW - margin * 2);
  const useRow = winW >= 560;
  const panelH = Math.round(
    Math.min(640, Math.max(360, stripW * 0.62, winH * 0.36)),
  );

  const uStuck = stuckUri || fallbackUri;
  const uFree = unstuckUri || stuckUri || fallbackUri;
  const dualPanels = Boolean(uStuck && uFree && uStuck !== uFree);

  const aLeft = useRef(new Animated.Value(1)).current;
  const aRight = useRef(new Animated.Value(1)).current;
  const loopRef = useRef(null);

  useEffect(() => {
    if (loopRef.current) {
      loopRef.current.stop();
      loopRef.current = null;
    }
    if (!dualPanels) {
      aLeft.setValue(1);
      aRight.setValue(1);
      return;
    }
    const beat = () =>
      Animated.sequence([
        Animated.parallel([
          Animated.timing(aLeft, { toValue: 0.88, duration: 450, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
          Animated.timing(aRight, { toValue: 1, duration: 450, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        ]),
        Animated.delay(500),
        Animated.parallel([
          Animated.timing(aLeft, { toValue: 1, duration: 450, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
          Animated.timing(aRight, { toValue: 0.88, duration: 450, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        ]),
        Animated.delay(500),
      ]);
    loopRef.current = Animated.loop(beat());
    loopRef.current.start();
    return () => {
      if (loopRef.current) loopRef.current.stop();
    };
  }, [dualPanels, aLeft, aRight]);

  const renderPanel = (uri, label, sub, animOpacity) => (
    <Animated.View style={[styles.comicPanelOuter, !useRow && styles.comicPanelOuterStack, { opacity: animOpacity }]}>
      <View style={styles.comicPanelBadge}>
        <Text style={styles.comicPanelBadgeText}>{label}</Text>
        <Text style={styles.comicPanelBadgeSub} numberOfLines={1}>{sub}</Text>
      </View>
      <View style={[styles.comicPanelInner, { height: useRow ? panelH : Math.min(400, panelH * 0.92) }]}>
        <Image source={{ uri }} style={styles.comicPanelImage} resizeMode="contain" />
      </View>
    </Animated.View>
  );

  return (
    <View style={[styles.bitstripWrap, { width: stripW }]}>
      <View style={[styles.bitstripStage, { width: stripW }]}>
        {dualPanels ? (
          <View style={[styles.comicStripRow, !useRow && styles.comicStripCol]}>
            {renderPanel(uStuck, '1', 'STUCK', aLeft)}
            <View style={[styles.comicStripGutter, !useRow && styles.comicStripGutterStack]} />
            {renderPanel(uFree, '2', 'ACTION', aRight)}
          </View>
        ) : (
          <View style={styles.comicStripSingle}>
            <View style={[styles.comicPanelInner, { height: panelH }]}>
              <Image source={{ uri: uStuck }} style={styles.comicPanelImage} resizeMode="contain" />
            </View>
          </View>
        )}
      </View>
      <View style={[styles.bitstripCaptionBubble, { maxWidth: stripW, alignSelf: 'stretch' }]}>
        <Text style={styles.bitstripCaptionLabel}>THE ACTION</Text>
        <Text style={styles.bitstripCaptionText} numberOfLines={4}>{caption}</Text>
        {panelDialogues?.length ? (
          <View style={styles.dialogueBlock}>
            {panelDialogues.map((line, idx) =>
              line ? (
                <Text key={idx} style={styles.dialogueLine}>
                  <Text style={styles.dialogueBadge}>P{idx + 1}</Text> {line}
                </Text>
              ) : null,
            )}
          </View>
        ) : null}
      </View>
    </View>
  );
}

export default function App() {
  const [steps, setSteps] = useState([]);
  const [stuckSteps, setStuckSteps] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('');
  const [threadId, setThreadId] = useState(null);
  const [selectedLanguage, setSelectedLanguage] = useState('English');
  const [mode, setMode] = useState('comic'); 
  const [stuckQuery, setStuckQuery] = useState('');
  const [showQueryModal, setShowQueryModal] = useState(false);
  const [activeStepWhy, setActiveStepWhy] = useState(null);
  const [selectedAsset, setSelectedAsset] = useState(null);
  const [missionError, setMissionError] = useState('');
  const { width: layoutW } = useWindowDimensions();

  const resolveBundledImageByQuery = (queryText) => {
    const q = String(queryText || '').toLowerCase();
    if (/\bstep\s*1\b|\bstep1\b/.test(q)) {
      return {
        source: Platform.OS === 'web' ? STEP1_WEB : STEP1_NATIVE,
        label: 'step1stuck.jpeg',
      };
    }
    if (/\bstep\s*2\b|\bstep2\b/.test(q)) {
      return {
        source: Platform.OS === 'web' ? STEP2_WEB : STEP2_NATIVE,
        label: 'step2.jpeg',
      };
    }
    return null;
  };

  /**
   * Bundled JPEGs from `require(...)`: never use `Image.resolveAssetSource` — it does not exist on
   * react-native-web (`Image.default.resolveAssetSource` is undefined). Always use expo-asset +
   * bundler shapes ({ uri }, string URL).
   */
  const resolveBundledImageUri = async (assetModule) => {
    if (typeof assetModule === 'string' && assetModule.trim()) {
      return assetModule.trim();
    }
    if (assetModule && typeof assetModule === 'object') {
      if (typeof assetModule.uri === 'string') return assetModule.uri;
      if (typeof assetModule.default === 'string') return assetModule.default;
      if (assetModule.default && typeof assetModule.default.uri === 'string') {
        return assetModule.default.uri;
      }
    }
    const expoAsset = Asset.fromModule(assetModule);
    await expoAsset.downloadAsync();
    const u = expoAsset.localUri || expoAsset.uri;
    if (u) return u;
    throw new Error('Bundled image could not be resolved.');
  };

  const readBundledImageAsBase64 = async (assetModule) => {
    const uri = await resolveBundledImageUri(assetModule);
    let base64 = '';
    if (Platform.OS === 'web') {
      const response = await fetch(uri);
      if (!response.ok) {
        throw new Error(`Bundled image fetch failed (${response.status}).`);
      }
      const blob = await response.blob();
      base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result || '').split(',')[1] || '');
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    } else {
      const fsUri =
        uri.startsWith('file://') || uri.startsWith('http://') || uri.startsWith('https://')
          ? uri
          : `file://${uri}`;
      base64 = await FileSystem.readAsStringAsync(fsUri, {
        encoding: FileSystem.EncodingType.Base64,
      });
    }
    if (!base64) throw new Error('Could not load bundled image data.');
    return { base64, uri, mimeType: 'image/jpeg' };
  };

  useEffect(() => {
    const initThread = async () => {
      try {
        setLoadingMessage('Initializing...');
        const thread = await backboardService.getOrCreateThread();
        setThreadId(thread.id);
      } catch (e) {
        console.error(e);
        setMissionError(formatMissionError(e));
      } finally {
        setLoadingMessage('');
      }
    };
    initThread();
  }, []);

  const handleLaunch = () => {
    setShowQueryModal(true);
  };

  const pickImage = async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') return;

    let result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      quality: 0.7,
    });

    if (!result.canceled) {
      setSelectedAsset(result.assets[0]);
    }
  };

  const runMission = async (customQuery = null) => {
    const parseModelArray = (response) => {
      const rawText = response?.content?.[0]?.text;
      if (!rawText) throw new Error('AI returned an empty response.');

      const cleanText = (t) => t.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      
      const tryParse = (text) => {
        try {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object' && Array.isArray(parsed.panels)) {
            return [{ ...parsed, panels: parsed.panels.slice(0, 2) }];
          }
          if (Array.isArray(parsed)) return parsed;
          if (parsed && typeof parsed === 'object') {
            const firstArray = Object.values(parsed).find((v) => Array.isArray(v));
            if (firstArray) return firstArray;
          }
        } catch (e) {
          return null;
        }
        return null;
      };

      // Strategy 1: Direct Cleaned
      let result = tryParse(cleanText(rawText));
      if (result) return result;

      // Strategy 2: Regex hunt — array or storyboard object
      const arrayMatch = rawText.match(/\[[\s\S]*\]/);
      if (arrayMatch) {
        result = tryParse(arrayMatch[0]);
        if (result) return result;
      }
      const objectMatch = rawText.match(/\{[\s\S]*"panels"[\s\S]*\}/);
      if (objectMatch) {
        result = tryParse(objectMatch[0]);
        if (result) return result;
      }

      throw new Error('Malformed AI data. Try submitting again!');
    };

    let missionSucceeded = false;
    setMissionError('');
    setShowQueryModal(false);
    setLoading(true);
    
    try {
      if (!backboardService.hasKey()) {
        throw new Error('API Key missing. Check .env file.');
      }

      let activeThreadId = threadId;
      if (!activeThreadId) {
        setLoadingMessage('Connecting...');
        const thread = await backboardService.getOrCreateThread();
        activeThreadId = thread.id;
        setThreadId(activeThreadId);
      }

      let base64;
      const queryForStep = typeof customQuery === 'string' ? customQuery : stuckQuery;
      const mappedBundled = resolveBundledImageByQuery(queryForStep);
      let workingAsset = selectedAsset;

      if (mappedBundled) {
        setLoadingMessage(`Using ${mappedBundled.label}...`);
        const bundled = await readBundledImageAsBase64(mappedBundled.source);
        base64 = bundled.base64;
        workingAsset = { uri: bundled.uri, mimeType: bundled.mimeType };
      } else if (selectedAsset) {
        setLoadingMessage('Processing uploaded photo...');
        if (Platform.OS === 'web') {
          const response = await fetch(selectedAsset.uri);
          const blob = await response.blob();
          base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result.split(',')[1]);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
        } else {
          base64 = await FileSystem.readAsStringAsync(selectedAsset.uri, {
            encoding: FileSystem.EncodingType.Base64,
          });
        }
      } else {
        throw new Error('Mention a step in your query (Step 1 or Step 2), or upload a photo.');
      }

      const imageMime = workingAsset?.mimeType || 'image/jpeg';
      const fallbackDataUri = base64
        ? `data:${imageMime};base64,${String(base64).replace(/\s/g, '')}`
        : workingAsset?.uri;

      if (mode === 'comic') {
        setLoadingMessage(`Creating story...`);
        const response = await backboardService.extractStuckToUnstuckStory(
          activeThreadId,
          base64,
          selectedLanguage,
          (stuckQuery || '').trim(),
          imageMime,
        );
        const parsedStory = parseModelArray(response);
        const finalSteps = [];
        for (let i = 0; i < parsedStory.length; i++) {
          const item = parsedStory[i];
          let panels = item.panels;
          if (!Array.isArray(panels) || panels.length === 0) {
            panels = [
              {
                panel: 1,
                scene_description: item.stuckAction || 'Unclear action before the fix.',
                characters: [{ name: 'Alex', appearance: 'college student, hoodie, messy hair' }],
                dialogue: '',
                camera_angle: 'medium shot',
              },
              {
                panel: 2,
                scene_description: item.unstuckAction || 'Correct action after the fix.',
                characters: [{ name: 'Alex', appearance: 'college student, hoodie, messy hair' }],
                dialogue: '',
                camera_angle: 'medium shot',
              },
            ];
          }
          panels = panels.slice(0, 2);
          if (panels.length < 2) {
            throw new Error('Storyboard must include 2 panels. Try submitting again.');
          }
          const row = { ...item, panels };
          setLoadingMessage(`Simplifying step ${i + 1}...`);
          const refined = await backboardService.refineComicStoryCopy(activeThreadId, row, selectedLanguage);
          const merged = { ...row, ...refined };
          console.log('[EasyManual comic-ui] merged step', {
            index: i,
            narratorStepsCount: merged.narratorSteps?.length ?? 0,
            hasWhy: !!merged.why,
            hasSuccessCheck: !!merged.successCheck,
            panelsCount: merged.panels?.length ?? 0,
            captionPreview: typeof merged.caption === 'string' ? merged.caption.slice(0, 80) : '',
          });
          setLoadingMessage(`Using your comic image for step ${i + 1}...`);
          const fallback = fallbackDataUri;
          finalSteps.push({
            ...merged,
            id: `story-${i}-${Date.now()}`,
            stuckUri: fallback,
            unstuckUri: fallback,
            originalUri: fallback,
          });
        }
        setSteps(finalSteps);
        setStuckSteps([]);
      } else {
        const query = typeof customQuery === 'string' ? customQuery : stuckQuery;
        setLoadingMessage(`Solving problem...`);
        const response = await backboardService.solveStuckPoint(activeThreadId, base64, query, selectedLanguage, imageMime);
        const parsed = parseModelArray(response);
        const finalStuck = [];
        for (let i = 0; i < parsed.length; i++) {
          const item = parsed[i];
          setLoadingMessage(`Simplifying step ${i + 1}...`);
          const refined = await backboardService.refineStuckStepCopy(activeThreadId, item, selectedLanguage);
          const merged = { ...item, ...refined };
          setLoadingMessage(`Using your comic image for step ${i + 1}...`);
          finalStuck.push({ ...merged, id: `stuck-${i}-${Date.now()}`, uri: fallbackDataUri });
        }
        setStuckSteps(finalStuck);
        setSteps([]);
      }
      missionSucceeded = true;
    } catch (error) {
      console.error('ERROR:', error);
      const msg = formatMissionError(error);
      setMissionError(msg);
      setShowQueryModal(true);
      Alert.alert('Mission Failed', msg);
    } finally {
      setLoading(false);
      setLoadingMessage('');
      if (missionSucceeded) {
        setSelectedAsset(null);
        setStuckQuery('');
      }
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <View style={styles.headerTextContainer}>
          <Text style={styles.headerTitle}>EasyManual</Text>
          <Text style={styles.headerDescription}>Simplifies instructions through comics.</Text>
        </View>
        <TouchableOpacity onPress={() => setMode(mode === 'comic' ? 'stuck' : 'comic')}>
          <View style={[styles.modeToggle, mode === 'stuck' && styles.modeToggleActive]}>
            {mode === 'comic' ? <HelpCircle size={24} color="#6366f1" /> : <Sparkles size={24} color="#fff" />}
          </View>
        </TouchableOpacity>
      </View>

      <View style={styles.langSelector}>
        <Globe size={18} color="#888" style={{ marginRight: 10 }} />
        {LANGUAGES.map((lang) => (
          <TouchableOpacity key={lang.value} onPress={() => setSelectedLanguage(lang.value)} style={[styles.langChip, selectedLanguage === lang.value && styles.langChipActive]}>
            <Text style={[styles.langText, selectedLanguage === lang.value && styles.langTextActive]}>{lang.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <ScrollView style={styles.scrollContainer} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {loading ? (
          <View style={styles.loaderContainer}>
            <ActivityIndicator size="large" color="#6366f1" />
            <Text style={styles.loaderText}>{loadingMessage}</Text>
          </View>
        ) : mode === 'stuck' && stuckSteps.length > 0 ? (
          <View style={styles.stuckResult}>
            <Text style={styles.taskLabel}>Targeted Solution</Text>
            {stuckSteps.map((step, i) => (
              <View key={step.id} style={styles.panel}>
                <View style={styles.panelHeader}>
                  <View style={styles.badge}><Text style={styles.badgeText}>{i + 1}</Text></View>
                  <Text style={styles.panelTitle}>{step.instruction}</Text>
                </View>
                <Image
                  source={{ uri: step.uri }}
                  style={[styles.panelImage, { width: layoutW - 40, height: Math.min(Math.max(380, layoutW * 0.72), 560) }]}
                  resizeMode="contain"
                />
                <TouchableOpacity style={styles.whyButton} onPress={() => setActiveStepWhy(activeStepWhy === step.id ? null : step.id)}>
                  <HelpCircle size={18} color="#6366f1" />
                  <Text style={styles.whyButtonText}>Why should I do this?</Text>
                </TouchableOpacity>
                {activeStepWhy === step.id && (
                  <View style={styles.explanationBox}><Text style={styles.explanationText}>{step.why}</Text></View>
                )}
                {i < stuckSteps.length - 1 && <View style={styles.divider} />}
              </View>
            ))}
          </View>
        ) : steps.length > 0 ? (
          steps.map((step, index) => (
            <View key={step.id} style={styles.panel}>
              <View style={styles.panelHeader}>
                <View style={styles.badge}><Text style={styles.badgeText}>{index + 1}</Text></View>
                <Text style={styles.panelTitle}>{step.caption}</Text>
              </View>
              <Image
                source={{ uri: step.originalUri || step.stuckUri || step.unstuckUri }}
                style={[styles.panelImage, { width: layoutW - 40, height: Math.min(Math.max(380, layoutW * 0.72), 560) }]}
                resizeMode="contain"
              />
              <View style={styles.comicFooter}>
                {step.narratorSteps?.length ? (
                  <View style={styles.narratorBox}>
                    <Text style={styles.narratorLabel}>WHAT THE NARRATOR DOES — STEP BY STEP</Text>
                    {step.narratorSteps.map((line, idx) => (
                      <Text key={idx} style={styles.narratorLine}>
                        <Text style={styles.narratorNum}>{idx + 1}.</Text> {line}
                      </Text>
                    ))}
                  </View>
                ) : null}
                {step.why ? (
                  <View style={styles.whyComicBox}>
                    <Text style={styles.whyComicLabel}>WHY THIS THOUGHT PROCESS WORKS (FROM THE COMIC)</Text>
                    <Text style={styles.whyComicText}>{step.why}</Text>
                  </View>
                ) : null}
                {!step.narratorSteps?.length && !step.why && step.successCheck ? (
                  <View style={styles.summaryBox}>
                    <Text style={styles.summaryLabel}>SUMMARY</Text>
                    <Text style={styles.summaryText}>{step.successCheck}</Text>
                  </View>
                ) : null}
                {!step.narratorSteps?.length && !step.why && !step.successCheck && Array.isArray(step.panels) && step.panels.length ? (
                  <View style={styles.panelFallbackBox}>
                    <Text style={styles.panelFallbackLabel}>STORYBOARD (NO LLM REFINE YET)</Text>
                    {step.panels.map((p, idx) => (
                      <View key={idx} style={{ marginBottom: 10 }}>
                        <Text style={styles.panelFallbackPanel}>Panel {idx + 1}</Text>
                        {p?.scene_description ? (
                          <Text style={styles.panelFallbackText}>{p.scene_description}</Text>
                        ) : null}
                        {p?.dialogue ? (
                          <Text style={styles.panelFallbackDialogue}>“{p.dialogue}”</Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
              {index < steps.length - 1 && <View style={styles.divider} />}
            </View>
          ))
        ) : (
          <View style={styles.emptyState}>
            <View style={styles.iconCircle}><Rocket size={48} color="#6366f1" /></View>
            <Text style={styles.emptyText}>{mode === 'comic' ? 'Create a Storyline' : 'Solve a Problem'}</Text>
            <Text style={styles.emptySubtext}>
              {mode === 'comic' ? 'Watch a character go from "Stuck" to "Unstuck".' : 'Tell me where you are stuck, and I will draw the solution.'}
            </Text>
          </View>
        )}
        <View style={{ height: 120 }} />
      </ScrollView>

      <Modal visible={showQueryModal} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <KeyboardAvoidingView behavior="padding" style={styles.modalContent}>
            <View style={styles.modalHeaderRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalHeaderTitle}>{mode === 'comic' ? 'New Storyline' : 'Stuck Solver'}</Text>
              </View>
              <TouchableOpacity style={styles.submitBtn} onPress={() => runMission()}>
                <Text style={styles.submitBtnText}>Submit</Text>
              </TouchableOpacity>
            </View>

            {missionError ? (
              <View style={styles.errorBanner}>
                <AlertTriangle size={16} color="#ef4444" />
                <Text style={styles.errorText}>{missionError}</Text>
              </View>
            ) : null}

            <TouchableOpacity style={styles.uploadArea} onPress={pickImage}>
              {selectedAsset ? (
                <View style={styles.previewContainer}>
                  <Image source={{ uri: selectedAsset.uri }} style={styles.previewImage} resizeMode="cover" />
                  <View style={styles.changeOverlay}><Camera size={20} color="#fff" /></View>
                </View>
              ) : (
                <View style={styles.uploadPlaceholder}>
                  <ImageIcon size={48} color="#6366f1" />
                  <Text style={styles.uploadText}>Upload Photo</Text>
                </View>
              )}
            </TouchableOpacity>

            <View style={styles.querySection}>
              <Text style={styles.queryLabel}>Query your problem</Text>
              <TextInput 
                style={styles.queryInput}
                placeholder={mode === 'comic' ? 'e.g. Cutting Parts — Step 1 (optional but helps)' : 'e.g. Which way does the bracket face?'}
                placeholderTextColor="#555"
                value={stuckQuery}
                onChangeText={setStuckQuery}
                multiline
              />
            </View>

            <TouchableOpacity style={styles.closeBtn} onPress={() => setShowQueryModal(false)}>
              <Text style={styles.closeBtnText}>Close</Text>
            </TouchableOpacity>
          </KeyboardAvoidingView>
        </View>
      </Modal>

      <View style={styles.footer}>
        <TouchableOpacity style={[styles.launchButton, mode === 'stuck' && styles.launchButtonStuck]} onPress={handleLaunch} disabled={loading}>
          <Rocket size={24} color="#fff" style={{ marginRight: 12 }} />
          <Text style={styles.launchButtonText}>{mode === 'comic' ? 'CREATE STORYLINE' : 'SOLVE PROBLEM'}</Text>
        </TouchableOpacity>
        {(steps.length > 0 || stuckSteps.length > 0) && (
          <TouchableOpacity style={styles.clearButton} onPress={() => { setSteps([]); setStuckSteps([]); setStuckQuery(''); setMissionError(''); }}>
            <Trash2 size={24} color="#666" />
          </TouchableOpacity>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0a0a0b' },
  header: { padding: 24, backgroundColor: '#121214', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  headerTextContainer: { flex: 1 },
  headerTitle: { fontSize: 28, fontWeight: '900', color: '#fff', letterSpacing: -1 },
  headerDescription: { fontSize: 12, color: '#888', marginTop: 4, fontWeight: '500' },
  modeToggle: { width: 50, height: 50, borderRadius: 25, backgroundColor: '#1e1e21', justifyContent: 'center', alignItems: 'center' },
  modeToggleActive: { backgroundColor: '#f59e0b' },
  langSelector: { flexDirection: 'row', paddingHorizontal: 24, paddingVertical: 15, backgroundColor: '#121214' },
  langChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 15, marginRight: 8, backgroundColor: '#1e1e21' },
  langChipActive: { backgroundColor: 'rgba(99, 102, 241, 0.2)', borderWidth: 1, borderColor: '#6366f1' },
  langText: { color: '#888', fontSize: 12, fontWeight: '600' },
  langTextActive: { color: '#6366f1' },
  scrollContainer: { flex: 1 },
  scrollContent: { flexGrow: 1 },
  loaderContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', marginTop: 100 },
  loaderText: { color: '#6366f1', marginTop: 20, fontSize: 16, fontWeight: '700' },
  emptyState: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 40, marginTop: 60 },
  stuckResult: { paddingBottom: 20 },
  taskLabel: { color: '#f59e0b', fontSize: 24, fontWeight: '900', margin: 24 },
  panel: { backgroundColor: '#0a0a0b', paddingBottom: 24 },
  panelHeader: { padding: 24, flexDirection: 'row', alignItems: 'center' },
  badge: { width: 34, height: 34, borderRadius: 10, backgroundColor: '#6366f1', justifyContent: 'center', alignItems: 'center', marginRight: 16 },
  badgeText: { color: '#fff', fontSize: 18, fontWeight: '900' },
  panelTitle: { color: '#ffffff', fontSize: 22, fontWeight: '900', flex: 1, lineHeight: 28 },
  panelImage: { borderRadius: 24, marginHorizontal: 20, backgroundColor: '#121214' },
  whyButton: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 24, marginTop: 20, padding: 12, borderRadius: 12, backgroundColor: '#121214', alignSelf: 'flex-start' },
  whyButtonText: { color: '#6366f1', marginLeft: 10, fontSize: 14, fontWeight: '700' },
  explanationBox: { marginHorizontal: 24, marginTop: 10, padding: 20, borderRadius: 15, backgroundColor: 'rgba(99, 102, 241, 0.05)', borderLeftWidth: 3, borderLeftColor: '#6366f1' },
  explanationText: { color: '#e5e5e5', fontSize: 16, lineHeight: 24, fontWeight: '500' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', justifyContent: 'center', alignItems: 'center' },
  modalContent: { backgroundColor: '#121214', width: width - 40, borderRadius: 30, padding: 24, borderWidth: 1, borderColor: '#222' },
  modalHeaderRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 20 },
  modalHeaderTitle: { color: '#fff', fontSize: 20, fontWeight: '900' },
  submitBtn: { backgroundColor: '#6366f1', paddingHorizontal: 20, paddingVertical: 10, borderRadius: 20 },
  submitBtnText: { color: '#fff', fontWeight: '900', fontSize: 14 },
  uploadArea: { width: '100%', height: 200, backgroundColor: '#1e1e21', borderRadius: 20, justifyContent: 'center', alignItems: 'center', overflow: 'hidden', borderStyle: 'dashed', borderWidth: 2, borderColor: '#333' },
  uploadPlaceholder: { alignItems: 'center' },
  uploadText: { color: '#6366f1', marginTop: 15, fontSize: 18, fontWeight: '900' },
  previewContainer: { width: '100%', height: '100%' },
  previewImage: { width: '100%', height: '100%' },
  changeOverlay: { position: 'absolute', bottom: 10, right: 10, backgroundColor: 'rgba(0,0,0,0.6)', padding: 10, borderRadius: 20 },
  querySection: { marginTop: 24 },
  queryLabel: { color: '#fff', fontSize: 18, fontWeight: '800', marginBottom: 12 },
  queryInput: { backgroundColor: '#1e1e21', borderRadius: 15, padding: 20, color: '#fff', fontSize: 16, minHeight: 80, textAlignVertical: 'top' },
  errorBanner: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(239, 68, 68, 0.1)', padding: 12, borderRadius: 10, marginBottom: 20, borderWidth: 1, borderColor: 'rgba(239, 68, 68, 0.3)' },
  errorText: { color: '#ef4444', fontSize: 12, marginLeft: 10, flex: 1, fontWeight: '600' },
  closeBtn: { marginTop: 20, alignSelf: 'center' },
  closeBtnText: { color: '#666', fontSize: 14, fontWeight: '700' },
  footer: { position: 'absolute', bottom: 0, left: 0, right: 0, padding: 30, flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(10, 10, 11, 0.9)' },
  launchButton: { flex: 1, height: 64, borderRadius: 32, backgroundColor: '#6366f1', flexDirection: 'row', justifyContent: 'center', alignItems: 'center', boxShadow: '0px 10px 20px rgba(99, 102, 241, 0.4)', elevation: 10 },
  launchButtonStuck: { backgroundColor: '#f59e0b' },
  launchButtonText: { color: '#fff', fontSize: 17, fontWeight: '900' },
  clearButton: { width: 64, height: 64, borderRadius: 32, backgroundColor: '#1e1e21', justifyContent: 'center', alignItems: 'center', marginLeft: 16 },
  bitstripWrap: { alignSelf: 'center', alignItems: 'stretch', paddingHorizontal: 20, marginTop: 8 },
  bitstripStage: {
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: '#f5f0e6',
    borderWidth: 4,
    borderColor: '#111',
    boxShadow: '0px 6px 0px rgba(0, 0, 0, 0.35)',
    elevation: 6,
    padding: 10,
  },
  comicStripRow: { flexDirection: 'row', alignItems: 'stretch' },
  comicStripCol: { flexDirection: 'column' },
  comicStripGutter: { width: 10, backgroundColor: '#111', alignSelf: 'stretch' },
  comicStripGutterStack: { width: '100%', height: 4, marginVertical: 6 },
  comicStripSingle: { alignItems: 'center' },
  comicPanelOuter: { flex: 1, minWidth: 0 },
  comicPanelOuterStack: { flex: 0, width: '100%' },
  comicPanelBadge: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  comicPanelBadgeText: { fontSize: 18, fontWeight: '900', color: '#111' },
  comicPanelBadgeSub: { fontSize: 11, fontWeight: '900', color: '#6366f1', letterSpacing: 1 },
  comicPanelInner: {
    backgroundColor: '#fff',
    borderRadius: 6,
    borderWidth: 3,
    borderColor: '#111',
    overflow: 'hidden',
    justifyContent: 'center',
  },
  comicPanelImage: { width: '100%', height: '100%' },
  bitstripCaptionBubble: {
    marginTop: 14,
    width: '100%',
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 14,
    backgroundColor: '#fff',
    borderWidth: 3,
    borderColor: '#111',
  },
  bitstripCaptionLabel: { fontSize: 10, fontWeight: '900', color: '#6366f1', letterSpacing: 1.2, marginBottom: 6 },
  bitstripCaptionText: { color: '#111', fontSize: 16, fontWeight: '800', lineHeight: 22 },
  dialogueBlock: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#e5e5e5' },
  dialogueLine: { color: '#333', fontSize: 14, fontWeight: '600', lineHeight: 20, marginBottom: 6 },
  dialogueBadge: { fontSize: 11, fontWeight: '900', color: '#6366f1' },
  comicFooter: { paddingHorizontal: 24, marginTop: 15 },
  narratorBox: {
    marginTop: 0,
    padding: 15,
    borderRadius: 15,
    backgroundColor: 'rgba(245, 158, 11, 0.1)',
    borderLeftWidth: 3,
    borderLeftColor: '#f59e0b',
  },
  narratorLabel: { fontSize: 10, fontWeight: '900', color: '#f59e0b', marginBottom: 10, letterSpacing: 1 },
  narratorLine: { color: '#e5e5e5', fontSize: 15, fontWeight: '600', lineHeight: 24, marginBottom: 8 },
  narratorNum: { color: '#f59e0b', fontWeight: '900', fontSize: 14 },
  whyComicBox: {
    marginTop: 12,
    padding: 15,
    borderRadius: 15,
    backgroundColor: 'rgba(99, 102, 241, 0.08)',
    borderLeftWidth: 3,
    borderLeftColor: '#6366f1',
  },
  whyComicLabel: { fontSize: 10, fontWeight: '900', color: '#6366f1', marginBottom: 8, letterSpacing: 1 },
  whyComicText: { color: '#d4d4d8', fontSize: 15, fontWeight: '600', lineHeight: 22 },
  summaryBox: {
    marginTop: 12,
    padding: 15,
    borderRadius: 15,
    backgroundColor: 'rgba(16, 185, 129, 0.1)',
    borderLeftWidth: 3,
    borderLeftColor: '#10b981',
  },
  summaryLabel: { fontSize: 10, fontWeight: '900', color: '#10b981', marginBottom: 8, letterSpacing: 1 },
  summaryText: { color: '#e5e5e5', fontSize: 15, fontWeight: '600', lineHeight: 22 },
  panelFallbackBox: {
    marginTop: 12,
    padding: 15,
    borderRadius: 15,
    backgroundColor: 'rgba(244, 63, 94, 0.08)',
    borderLeftWidth: 3,
    borderLeftColor: '#f43f5e',
  },
  panelFallbackLabel: { fontSize: 10, fontWeight: '900', color: '#f43f5e', marginBottom: 10, letterSpacing: 1 },
  panelFallbackPanel: { color: '#fda4af', fontSize: 12, fontWeight: '800', marginBottom: 4 },
  panelFallbackText: { color: '#e5e5e5', fontSize: 14, fontWeight: '600', lineHeight: 20 },
  panelFallbackDialogue: { color: '#a8a29e', fontSize: 13, fontStyle: 'italic', marginTop: 4 },
  tipBox: { backgroundColor: 'rgba(16, 185, 129, 0.05)', padding: 15, borderRadius: 15, flexDirection: 'row', alignItems: 'flex-start', borderLeftWidth: 3, borderLeftColor: '#10b981' },
  tipLabel: { fontSize: 10, fontWeight: '900', color: '#10b981', marginBottom: 2, letterSpacing: 1 },
  tipText: { color: '#e5e5e5', fontSize: 15, fontWeight: '600', lineHeight: 22 },
  divider: { height: 4, backgroundColor: '#121214', marginTop: 40, marginHorizontal: 40, borderRadius: 2 },
});
