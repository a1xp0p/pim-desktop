package ru.pim.chat

// Два источника ответов (служба и окно) могут вернуть одни сообщения.
fun main() {
    val c = MessageCursor("alice")
    c.advance(100,true)
    check(!c.incoming(101,"bob","alice",0,null))
    c.advance(105,false)
    check(!c.incoming(105,"bob","alice",0,null))
    check(!c.incoming(106,"alice","bob",0,null))
    check(!c.incoming(106,"bob","alice",106,null))
    check(!c.incoming(106,"bob","alice",0,"bob"))
    check(c.incoming(106,"bob","alice",105,null))
    check(c.incoming(107,"bob","@team",0,"bob"))
    check(!c.incoming(107,"bob","@team",0,"@team"))
    c.advance(107,true)
    c.advance(104,false)
    check(!c.incoming(107,"bob","@team",0,null))
    check(MessageCursor("alice",c.after).incoming(108,"bob","alice",0,null))
    println("PASS")
}
