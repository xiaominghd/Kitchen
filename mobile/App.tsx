import Constants from 'expo-constants';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Image,
  KeyboardAvoidingView,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

const COLORS = {
  page: '#F8F1E4',
  green: '#2F4A3A',
  orange: '#D96138',
  muted: '#7A6E5F'
};

const APP_URL = String(
  Constants.expoConfig?.extra?.appUrl ?? 'http://39.96.217.54:8787'
).replace(/\/+$/, '');

type Stage = 'loading' | 'ready' | 'error';

function isInternalUrl(url: string): boolean {
  return (
    url === APP_URL ||
    url.startsWith(`${APP_URL}/`) ||
    url.startsWith(`${APP_URL}?`) ||
    url.startsWith(`${APP_URL}#`)
  );
}

export default function App() {
  const webViewRef = useRef<ComponentRef<typeof WebView>>(null);
  const stageRef = useRef<Stage>('loading');
  // 每次重开壳都换启动参数并禁用 WebView 缓存，避免线上 H5 更新后仍显示旧页面。
  const [startUrl] = useState(() => `${APP_URL}/?launch=${Date.now()}`);
  const [stage, setStage] = useState<Stage>('loading');
  const [canGoBack, setCanGoBack] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  const updateStage = useCallback((next: Stage) => {
    stageRef.current = next;
    setStage(next);
  }, []);

  const handleRetry = useCallback(() => {
    updateStage('loading');
    webViewRef.current?.reload();
  }, [updateStage]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        // H5 有打开的弹层时，返回键先关弹层，不要直接把整个 WebView 退回上一页。
        if (modalOpen && webViewRef.current) {
          webViewRef.current.injectJavaScript(
            "window.dispatchEvent(new Event('hellokitchen:back')); true;"
          );
          return true;
        }
        if (canGoBack && webViewRef.current) {
          webViewRef.current.goBack();
          return true;
        }
        return false;
      }
    );
    return () => subscription.remove();
  }, [canGoBack, modalOpen]);

  const handleShouldStartLoad = (url: string) => {
    if (
      url === 'about:blank' ||
      url.startsWith('data:') ||
      url.startsWith('blob:') ||
      isInternalUrl(url)
    ) {
      return true;
    }

    if (/^(https?:|mailto:|tel:)/i.test(url)) {
      void Linking.openURL(url).catch(() => undefined);
    }
    return false;
  };

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <KeyboardAvoidingView style={styles.root} behavior="padding">
          <WebView
            ref={webViewRef}
            source={{ uri: startUrl }}
            style={styles.webview}
            originWhitelist={['http://*', 'https://*']}
            javaScriptEnabled
            domStorageEnabled
            sharedCookiesEnabled
            thirdPartyCookiesEnabled
            cacheEnabled={false}
            overScrollMode="never"
            showsVerticalScrollIndicator={false}
            setSupportMultipleWindows={false}
            allowsBackForwardNavigationGestures
            onLoadStart={() => setModalOpen(false)}
            onLoadEnd={() => {
              if (stageRef.current === 'loading') updateStage('ready');
            }}
            onError={() => updateStage('error')}
            onMessage={(event) => {
              try {
                const message = JSON.parse(event.nativeEvent.data) as {
                  type?: string;
                  open?: boolean;
                };
                if (message.type === 'hellokitchen:modal-state') {
                  setModalOpen(message.open === true);
                }
              } catch {
                // 忽略 H5 页面发出的其他消息。
              }
            }}
            onNavigationStateChange={(navigation) => {
              setCanGoBack(navigation.canGoBack);
            }}
            onShouldStartLoadWithRequest={(request) => {
              if (request.isTopFrame === false) return true;
              return handleShouldStartLoad(request.url);
            }}
          />

          {stage === 'loading' ? (
            <View style={styles.overlay} pointerEvents="auto">
              <Image
                source={require('./assets/icon.png')}
                style={styles.brandImage}
                accessibilityLabel="HelloKitchen"
              />
              <Text style={styles.brandTitle}>HelloKitchen</Text>
              <Text style={styles.brandTagline}>小两口食堂</Text>
              <View style={styles.loadingRow}>
                <ActivityIndicator
                  style={styles.spinner}
                  color={COLORS.orange}
                  size="small"
                />
                <Text style={styles.loadingText}>正在打开…</Text>
              </View>
            </View>
          ) : null}

          {stage === 'error' ? (
            <View style={styles.overlay} pointerEvents="auto">
              <Image
                source={require('./assets/icon.png')}
                style={styles.brandImage}
                accessibilityLabel="HelloKitchen"
              />
              <Text style={styles.errorTitle}>暂时连不上 HelloKitchen</Text>
              <Text style={styles.errorText}>
                检查一下手机网络，再试一次。
              </Text>
              <Pressable
                style={({ pressed }) => [
                  styles.retryButton,
                  pressed ? styles.retryButtonPressed : null
                ]}
                accessibilityRole="button"
                accessibilityLabel="再试一次"
                onPress={handleRetry}
              >
                <Text style={styles.retryText}>再试一次</Text>
              </Pressable>
            </View>
          ) : null}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.page
  },
  root: {
    flex: 1,
    backgroundColor: COLORS.page
  },
  webview: {
    flex: 1,
    backgroundColor: COLORS.page
  },
  overlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    backgroundColor: COLORS.page
  },
  brandImage: {
    width: 88,
    height: 88,
    borderRadius: 24,
    marginBottom: 14
  },
  brandTitle: {
    color: COLORS.green,
    fontSize: 25,
    fontWeight: '700',
    letterSpacing: 0.2,
    marginBottom: 4
  },
  brandTagline: {
    color: COLORS.muted,
    fontSize: 12,
    letterSpacing: 2,
    marginBottom: 26
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center'
  },
  spinner: {
    marginRight: 8
  },
  loadingText: {
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 20
  },
  errorTitle: {
    color: COLORS.green,
    fontSize: 22,
    fontWeight: '700',
    lineHeight: 30,
    marginBottom: 8,
    textAlign: 'center'
  },
  errorText: {
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 21,
    marginBottom: 22,
    textAlign: 'center'
  },
  retryButton: {
    minWidth: 140,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 22,
    borderRadius: 999,
    backgroundColor: COLORS.orange
  },
  retryButtonPressed: {
    opacity: 0.78
  },
  retryText: {
    color: '#FFF8EE',
    fontSize: 14,
    fontWeight: '700'
  }
});
