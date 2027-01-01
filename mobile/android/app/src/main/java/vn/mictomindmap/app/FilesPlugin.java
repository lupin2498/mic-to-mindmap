package vn.mictomindmap.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.UUID;

/**
 * Plugin "M2MFiles": lưu file do giao diện web tạo ra (biên bản Markdown, sơ đồ SVG/PNG). WebView của Android bỏ qua liên kết
 * tải về, nên thiếu plugin này thì bấm nút xuất không có gì xảy ra. Giao diện web gọi trong download() (app/static/app.js).
 *
 * save({name, type, data: base64}) -> {saved}: mở bảng lưu của máy để người dùng chọn chỗ rồi ghi file vào đó; người dùng
 * đóng bảng thì saved = false. Bảng này có sẵn trên mọi máy Android và không cần quyền bộ nhớ.
 */
@CapacitorPlugin(name = "M2MFiles")
public class FilesPlugin extends Plugin {

    private static final String FOLDER = "exports";

    @PluginMethod
    public void save(PluginCall call) {
        File file;
        try {
            file = stage(call.getString("data", ""));
        } catch (IOException | IllegalArgumentException e) {
            call.reject("Không tạo được file, có thể máy đã hết bộ nhớ", "storage", e);
            return;
        }
        // Lúc bảng lưu che ứng dụng, Capacitor cất lại mọi tham số của lệnh này; để nguyên nội dung file (ảnh sơ đồ cỡ 1 MB) ở
        // đó là vượt mức Android cho phép và ứng dụng bị đóng. Chỉ giữ tên file tạm.
        call.getData().remove("data");
        call.getData().put("file", file.getName());
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(call.getString("type", "application/octet-stream"));
        intent.putExtra(Intent.EXTRA_TITLE, call.getString("name", "mic-to-mindmap"));
        try {
            startActivityForResult(call, intent, "onPlaceChosen");
        } catch (ActivityNotFoundException e) {
            file.delete();
            call.reject("Máy này không có ứng dụng quản lý tệp để chọn chỗ lưu", "unavailable", e);
        }
    }

    @ActivityCallback
    private void onPlaceChosen(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        File file = new File(folder(), call.getString("file", ""));
        Intent data = result.getData();
        Uri target = result.getResultCode() == Activity.RESULT_OK && data != null ? data.getData() : null;
        if (target == null) {
            file.delete();
            answer(call, false);
            return;
        }
        getBridge().execute(() -> write(call, file, target));
    }

    private void write(PluginCall call, File file, Uri target) {
        // "wt": người dùng chọn đè lên file cũ dài hơn thì phải xóa hết phần cũ
        try (
            InputStream in = new FileInputStream(file);
            OutputStream out = getContext().getContentResolver().openOutputStream(target, "wt")
        ) {
            if (out == null) {
                throw new IOException("không mở được chỗ lưu");
            }
            byte[] buffer = new byte[64 * 1024];
            int count;
            while ((count = in.read(buffer)) > 0) {
                out.write(buffer, 0, count);
            }
        } catch (IOException | RuntimeException e) {
            call.reject("Không ghi được file vào chỗ đã chọn", "storage", e);
            return;
        } finally {
            file.delete();
        }
        answer(call, true);
    }

    private static void answer(PluginCall call, boolean saved) {
        JSObject result = new JSObject();
        result.put("saved", saved);
        call.resolve(result);
    }

    private File folder() {
        return new File(getContext().getCacheDir(), FOLDER);
    }

    private File stage(String base64) throws IOException {
        byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
        File folder = folder();
        File[] leftovers = folder.listFiles();   // lần xuất trước bị ngắt giữa chừng
        if (leftovers != null) {
            for (File old : leftovers) {
                old.delete();
            }
        }
        if (!folder.isDirectory() && !folder.mkdirs()) {
            throw new IOException("không tạo được thư mục tạm");
        }
        File file = new File(folder, UUID.randomUUID() + ".tmp");
        try (OutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        }
        return file;
    }
}
