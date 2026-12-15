/**
 * 拡張機能の「オプション」の入口（manifest の options_page）。履歴の画面の設定へ移るだけ。
 * なぜ別のページか: options_page に「app.html#settings」のような # 付きの値を書くと、ストアの検査や
 * Chrome の版によってファイルとして解釈されるかが確かでない。ふつうのファイル名にして、ここで移る。
 */
location.replace(chrome.runtime.getURL('app.html#settings'));
