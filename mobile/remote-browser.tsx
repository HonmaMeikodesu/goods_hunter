import { useMemo, useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { Action } from './action';
import { cornflowerSpace as space, cornflowerType as typography } from './design/menma/native';
import { useCornflower } from './design/menma/react-native';

const path = '/api/mobile/remote-browser';

export function RemoteBrowser({ server, ticket, onClose }: { server: string; ticket: string; onClose: () => void }) {
  const { colors } = useCornflower();
  const [error, setError] = useState('');
  const source = useMemo(() => ({ uri: server + path + '/connect', method: 'POST', body: 'ticket=' + ticket }), [server, ticket]);

  function canNavigate(address: string) {
    try {
      const url = new URL(address);
      return url.origin === server && (url.pathname === path + '/connect' || url.pathname === path + '/view/vnc.html');
    } catch {
      return false;
    }
  }

  return <Modal visible onRequestClose={onClose}>
    <SafeAreaView style={[styles.fill, { backgroundColor: colors.surface }]}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.onSurface }]}>容器浏览器</Text>
        <Action label="关闭" onPress={onClose} />
      </View>
      {error ? <View style={styles.feedback}>
        <Text accessibilityRole="alert" style={[styles.body, { color: colors.error }]}>{error}</Text>
      </View> : <WebView source={source}
        style={[styles.fill, { backgroundColor: colors.surfaceContainer }]}
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={event => event.isTopFrame === false || canNavigate(event.url)}
        thirdPartyCookiesEnabled={false}
        mixedContentMode="never"
        setSupportMultipleWindows={false}
        javaScriptCanOpenWindowsAutomatically={false}
        allowFileAccess={false}
        startInLoadingState
        renderLoading={() => <View style={[styles.feedback, { backgroundColor: colors.surface }]}>
          <ActivityIndicator accessibilityLabel="正在连接容器浏览器" color={colors.primary} />
        </View>}
        onError={() => setError('容器浏览器连接失败。请关闭后重新打开。')}
        onHttpError={({ nativeEvent }) => {
          if (!canNavigate(nativeEvent.url)) return;
          setError(nativeEvent.statusCode === 401 ? '操作会话已失效。请关闭后重新打开。' : '容器浏览器暂时无法连接。');
        }} />}
    </SafeAreaView>
  </Modal>;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: space[12], paddingHorizontal: space[16], paddingVertical: space[8] },
  title: { flex: 1, ...typography.titleMedium },
  body: { ...typography.bodyMedium },
  feedback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space[4] },
});
