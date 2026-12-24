// 检查真实页面和虚拟主机。仅访问本容器的回环地址，不使用环境代理。
package main

import (
	"net/http"
	"os"
	"time"
)

func main() {
	client := http.Client{
		Timeout:   2 * time.Second,
		Transport: &http.Transport{Proxy: nil},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	req, err := http.NewRequest(http.MethodGet, "http://127.0.0.1/", nil)
	if err != nil {
		os.Exit(1)
	}
	req.Host = "ioa.saop.cc"
	res, err := client.Do(req)
	if err != nil {
		os.Exit(1)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		os.Exit(1)
	}
}
