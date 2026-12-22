import { CameraView, useCameraPermissions } from "expo-camera";
import { useRef, useState } from "react";
import { Image, Linking, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

const PRIVACY_POLICY_URL = "https://splittip.app/privacy";

// Many keypads type "12,50", so accept a comma as the decimal separator.
const parseAmount = (text: string) => Number(text.replace(",", "."));

export function App() {
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen}>
        <SplitScreen />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function SplitScreen() {
  const camera = useRef<CameraView>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [capturing, setCapturing] = useState(false);
  const [cameraBlocked, setCameraBlocked] = useState(false);
  const [receiptUri, setReceiptUri] = useState<string>();
  const [total, setTotal] = useState("");
  const [people, setPeople] = useState("2");

  const openCamera = async () => {
    const result = permission?.granted ? permission : await requestPermission();
    if (result.granted) setCapturing(true);
    else setCameraBlocked(!result.canAskAgain);
  };

  const takePhoto = async () => {
    const photo = await camera.current?.takePictureAsync();
    if (photo) setReceiptUri(photo.uri);
    setCapturing(false);
  };

  if (capturing) {
    return (
      <View style={styles.screen}>
        <CameraView ref={camera} style={styles.screen} facing="back" />
        <View style={styles.row}>
          <Pressable style={styles.button} onPress={takePhoto}>
            <Text style={styles.buttonText}>Take photo</Text>
          </Pressable>
          <Pressable style={styles.button} onPress={() => setCapturing(false)}>
            <Text style={styles.buttonText}>Cancel</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const share = parseAmount(total) / Math.max(1, parseAmount(people));
  return (
    <View style={styles.content}>
      <TextInput style={styles.input} placeholder="Bill total" keyboardType="decimal-pad" value={total} onChangeText={setTotal} />
      <TextInput style={styles.input} placeholder="People" keyboardType="number-pad" value={people} onChangeText={setPeople} />
      <Text style={styles.result}>Each pays {Number.isFinite(share) ? share.toFixed(2) : "–"}</Text>
      <Pressable style={styles.button} onPress={openCamera}>
        <Text style={styles.buttonText}>Add a photo of the receipt</Text>
      </Pressable>
      {cameraBlocked && (
        <Pressable onPress={() => Linking.openSettings()}>
          <Text>Camera access is off. Turn it on in Settings to attach a receipt.</Text>
        </Pressable>
      )}
      {receiptUri && <Image source={{ uri: receiptUri }} style={styles.receipt} />}
      <Pressable onPress={() => Linking.openURL(PRIVACY_POLICY_URL)}>
        <Text style={styles.link}>Privacy policy</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flex: 1, padding: 24, gap: 16 },
  row: { flexDirection: "row", justifyContent: "space-around", padding: 16 },
  input: { borderWidth: 1, borderColor: "#c4ccd0", borderRadius: 8, padding: 12, fontSize: 18 },
  result: { fontSize: 24, fontWeight: "600" },
  button: { backgroundColor: "#107a6e", borderRadius: 8, padding: 14, alignItems: "center" },
  buttonText: { color: "#fff", fontSize: 16 },
  receipt: { width: 120, height: 160 },
  link: { color: "#107a6e", textDecorationLine: "underline" },
});
