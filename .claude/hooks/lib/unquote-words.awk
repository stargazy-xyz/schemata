# block-force-push.sh / block-no-verify.sh から呼ぶ(POSIX awk。LC_ALL=C で実行する)。
# 引用符で囲んで書いた語は、git には引用符の無い語として届く。判定できるように引用符を外す。
# 空白・区切り文字・展開($ `)を含む中身は、引数の 1 語分の目印 Q に置き換える(本文を判定対象にしない)。
# 短いオプションに続けて書いた値(-m"...")も、フラグの結合と読み違えないように Q にする。
# 改行は、呼び出し側で \001 に置き換えた形で受け取り、そのまま返す。

{
  total = split($0, ch, "")
  out = ""
  word = ""
  i = 1
  while (i <= total) {
    c = ch[i]
    if (c == "\"" || c == "\047") {
      inner = ""
      plain = 1
      closed = 0
      for (j = i + 1; j <= total; j++) {
        if (ch[j] == c) { closed = 1; break }
        if (c == "\"" && ch[j] == "\\") { plain = 0; j++; continue }
        if (ch[j] ~ /[ \t;&|<>()$`"'\\\001]/) plain = 0
        inner = inner ch[j]
      }
      # 閉じていない引用符は、残りをそのまま返す
      if (!closed) { for (; i <= total; i++) out = out ch[i]; break }
      if (!plain || inner == "" || word ~ /^-[A-Za-z]+$/) inner = "Q"
      out = out inner
      word = word inner
      i = j + 1
      continue
    }
    out = out c
    if (c ~ /[ \t;&|\001]/) word = ""; else word = word c
    i++
  }
  print out
}
