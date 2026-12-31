package vn.mictomindmap.app;

import java.util.List;

/**
 * Mốc từng từ của một đoạn văn bản: vị trí của từ trong văn bản và giây bắt đầu tính từ đầu file. Giao diện web dựa vào đó
 * để biết người nói nghỉ ở đâu (app/static/speech.js). Thuần Java, kiểm thử trên JVM bằng WordTimesTest.
 */
final class WordTimes {
    final int[] at;
    final double[] start;

    private WordTimes(int[] at, double[] start) {
        this.at = at;
        this.start = start;
    }

    /**
     * words: các từ theo thứ tự nói; millis: lúc bắt đầu từng từ, tính từ đầu phiên nhận dạng. Trả về null khi các từ không
     * khớp với văn bản (bộ nhận dạng trả văn bản đã viết lại số, ngày tháng...).
     */
    static WordTimes locate(String text, List<String> words, List<Long> millis) {
        int count = words.size();
        if (count == 0 || count != millis.size()) {
            return null;
        }
        int[] at = new int[count];
        double[] start = new double[count];
        int from = 0;
        for (int i = 0; i < count; i++) {
            String word = words.get(i) == null ? "" : words.get(i).trim();
            int found = word.isEmpty() ? -1 : text.indexOf(word, from);
            if (found < 0) {
                return null;
            }
            at[i] = found;
            start[i] = millis.get(i) / 1000.0;
            from = found + word.length();
        }
        return new WordTimes(at, start);
    }

    /** Phiên nhận dạng bắt đầu ở giây thứ seconds của file. */
    WordTimes shifted(double seconds) {
        double[] moved = new double[start.length];
        for (int i = 0; i < start.length; i++) {
            moved[i] = start[i] + seconds;
        }
        return new WordTimes(at, moved);
    }
}
