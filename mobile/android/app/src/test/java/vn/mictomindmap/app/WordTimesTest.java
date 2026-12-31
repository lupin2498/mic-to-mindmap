package vn.mictomindmap.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertNull;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

import org.junit.Test;

/** Khớp mốc thời gian của từng từ với văn bản mà bộ nhận dạng trả về. */
public class WordTimesTest {

    private static WordTimes locate(String text, List<String> words, Long... millis) {
        return WordTimes.locate(text, words, Arrays.asList(millis));
    }

    @Test
    public void findsEveryWordInOrder() {
        WordTimes found = locate("Họp về giá, giá mới.", Arrays.asList("Họp", " về ", "giá,", "giá", "mới."), 0L, 300L, 620L, 2_500L, 2_800L);
        assertArrayEquals("từ lặp lại lấy đúng lần sau", new int[] { 0, 4, 7, 12, 16 }, found.at);
        assertArrayEquals(new double[] { 0, 0.3, 0.62, 2.5, 2.8 }, found.start, 1e-9);
        WordTimes moved = found.shifted(60);
        assertArrayEquals(found.at, moved.at);
        assertArrayEquals(new double[] { 60, 60.3, 60.62, 62.5, 62.8 }, moved.start, 1e-9);
    }

    @Test
    public void givesUpWhenWordsDoNotMatchTheText() {
        assertNull("số đã được viết lại", locate("giảm 20%", Arrays.asList("giảm", "hai", "mươi", "phần", "trăm"), 0L, 1L, 2L, 3L, 4L));
        assertNull("thứ tự khác", locate("một hai", Arrays.asList("hai", "một"), 0L, 1L));
        assertNull(locate("một hai", Arrays.asList("một", " "), 0L, 1L));
        assertNull(locate("một hai", Arrays.asList("một", null), 0L, 1L));
        assertNull("thiếu mốc", locate("một hai", Arrays.asList("một", "hai"), 0L));
        assertNull(locate("một hai", Collections.<String>emptyList()));
    }
}
