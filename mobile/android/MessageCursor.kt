package ru.pim.chat

// Уведомления не двигают курсор истории интерфейса и не помечают чат прочитанным.
// Для личного сообщения ключ прочтения — логин отправителя, для группы — её адрес.
class MessageCursor(private val user: String, var after: Long = -1) {
    fun incoming(seq: Long, from: String, to: String, read: Long, open: String?): Boolean {
        val channel = if (to == user) from else to
        return after >= 0 && seq > after && seq > read && from != user && channel != open
    }

    fun advance(cursor: Long, more: Boolean) {
        // При первом входе дождаться последней страницы, чтобы история не звучала как новая.
        if (after < 0 && more) return
        after = maxOf(after,cursor)
    }
}
