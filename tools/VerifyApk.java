import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** JDK 17 校验安装包，只流式读取，不解压到磁盘。 */
final class VerifyApk {
    public static void main(String[] args) throws Exception {
        Map<String,String> expected = new HashMap<>();
        BufferedReader lines = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = lines.readLine()) != null) {
            int i = line.indexOf('\t');
            if (i != 64 || !line.startsWith("assets/", i + 1) ||
                expected.put(line.substring(i + 1), line.substring(0, i)) != null) {
                throw new IOException("Invalid asset list");
            }
        }
        if (expected.isEmpty()) throw new IOException("Empty asset list");
        int count = expected.size();
        Set<String> names = new HashSet<>();
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[1024 * 256];
        long bytes = 0;
        try (ZipFile file = new ZipFile(args[0])) {
            Enumeration<? extends ZipEntry> entries = file.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                String name = entry.getName();
                if (!names.add(name) || name.startsWith("/") || name.contains("\\") || name.contains("../"))
                    throw new IOException("Invalid APK entry: " + name);
                if (entry.isDirectory() || !name.startsWith("assets/")) continue;
                // Capacitor CLI generates two empty shims when no Cordova plugin is installed.
                if ((name.equals("assets/public/cordova.js") || name.equals("assets/public/cordova_plugins.js"))
                        && entry.getSize() == 0) continue;
                String hash = expected.remove(name);
                if (hash == null) throw new IOException("Unexpected APK asset: " + name);
                sha.reset();
                try (InputStream stream = file.getInputStream(entry)) {
                    int n;
                    while ((n = stream.read(buffer)) >= 0) {
                        sha.update(buffer, 0, n);
                        bytes += n;
                    }
                }
                if (!hash.equals(HexFormat.of().formatHex(sha.digest())))
                    throw new IOException("APK asset mismatch: " + name);
            }
        }
        if (!expected.isEmpty()) throw new IOException("Missing APK asset: " + expected.keySet().iterator().next());
        System.out.println(count + " " + bytes);
    }
}
