javascript// index.js (版本 1.0)
function welcome() {
    console.log("Hello, World!");
}
function welcome(name) {
    if (!name) {
        name = '访客';
    }
    console.log(`Hello, ${name}!`);
}

welcome(); // 不传参数，默认显示'访客'
welcome('小明'); // 传入用户名q