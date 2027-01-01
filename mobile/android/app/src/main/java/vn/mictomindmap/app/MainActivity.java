package vn.mictomindmap.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Hai plugin nằm ngay trong ứng dụng (không phải gói npm) nên phải đăng ký tay, trước super.onCreate
        registerPlugin(SpeechPlugin.class);   // nhận dạng giọng nói
        registerPlugin(FilesPlugin.class);    // lưu file xuất ra
        super.onCreate(savedInstanceState);
    }
}
